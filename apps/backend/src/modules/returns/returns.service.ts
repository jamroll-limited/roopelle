import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, PERMISSIONS as P, toMinor, type Paginated, type ReturnCheckInput, type ReturnDTO, type PendingReturnDTO, type ReturnIntakeInput, type ReturnReceiveInput, type ReturnRoomDTO } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import { csv } from '../../common/csv.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { dhakaStart } from '../dashboard/order-filters.js';
import { MissingGoodsService, returnedUnits } from '../delivery/missing-goods.service.js';
import { deliveryPartnersOf } from '../delivery/partner-ledger.js';
import { orderNumber } from '../orders/orders.service.js';
import { partialTotal } from '../orders/outcome.js';
import { fieldError } from '../purchases/purchases.service.js';
import { lateReturnMinor } from '../reports/sold.js';
import { spread, StockService } from '../stock/stock.service.js';

/** App setting: when on, a Delivered order can take a Return too (goods the Customer sends back later). Off by default. */
export const LATE_RETURNS_KEY = 'returns.late';
/** App setting: the reasons a Return can give (a list of texts), like `order.rejectReasons`. */
export const RETURN_REASONS_KEY = 'returns.reasons';
export const OPENED_REASON = 'Opened by Customer';

/** `from`/`to` are Bangladesh days (YYYY-MM-DD) of the day the Return was received; `status` and `late` are left out to get every Return. */
export interface ReturnFilter { q?: string; status?: 'OPEN' | 'CHECKED'; partnerId?: string; from?: string; to?: string; productId?: string; variantId?: string; late?: boolean }

export interface Who { id: string; permissions: string[] }

const include = {
  order: { select: { number: true, addresses: { where: { type: 'SHIPPING' }, take: 1, select: { fullName: true } } } },
  createdBy: { select: { name: true } }, checkedBy: { select: { name: true } },
  lines: { orderBy: { id: 'asc' }, include: { orderItem: { select: { productName: true, variantName: true, sku: true } } } },
} satisfies Prisma.ReturnInclude;
type Row = Prisma.ReturnGetPayload<{ include: typeof include }>;

const dto = (r: Row): ReturnDTO => ({
  id: r.id, orderId: r.orderId, orderNumber: orderNumber(r.order.number), status: r.status, late: r.late, reason: r.reason, note: r.note, customerName: r.order.addresses[0]?.fullName ?? '',
  createdBy: r.createdBy?.name ?? null, createdAt: r.createdAt.toISOString(), checkedBy: r.checkedBy?.name ?? null, checkedAt: r.checkedAt?.toISOString() ?? null,
  lines: r.lines.map((l) => ({ id: l.id, orderItemId: l.orderItemId, name: l.orderItem.productName, variant: l.orderItem.variantName, sku: l.orderItem.sku, quantity: l.quantity, fit: l.fitQuantity, unfit: l.unfitQuantity, missing: l.missingQuantity, opened: l.opened, unfitReason: l.unfitReason })),
});

/**
 * Per order line, how many more units may be received: what the Customer refused (`quantity - keptQuantity`) less the units Missing goods and earlier checked
 * Returns already account for; a line with no outcome figure (Pathao, or moved by PATCH status) allows what was ordered less the units already received; a
 * Delivered order allows what the Customer still holds. A line whose Return is waiting for the check takes no second Return until it is checked.
 */
async function rooms(db: Tx, order: { status: string; items: { id: string; quantity: number; keptQuantity: number | null }[] }) {
  const ids = order.items.map((i) => i.id);
  const missing = await db.missingGoods.groupBy({ by: ['orderItemId'], where: { orderItemId: { in: ids } }, _sum: { quantity: true } });
  const lines = await db.returnLine.findMany({ where: { orderItemId: { in: ids } }, select: { orderItemId: true, open: true, fitQuantity: true, unfitQuantity: true } });
  return new Map(order.items.map((i) => {
    const mine = lines.filter((l) => l.orderItemId === i.id);
    const waiting = mine.some((l) => l.open);
    const covered = mine.reduce((n, l) => n + (l.fitQuantity ?? 0) + (l.unfitQuantity ?? 0), 0);
    const recorded = missing.find((m) => m.orderItemId === i.id)?._sum.quantity ?? 0;
    const room = order.status === 'DELIVERED' ? (i.keptQuantity ?? i.quantity) : i.quantity - (i.keptQuantity ?? 0) - recorded - covered;
    return [i.id, { room: waiting ? 0 : Math.max(0, room), waiting }] as const;
  }));
}

/**
 * Refused goods coming back to the store. Intake (Order team, or the Delivery man who carried the order) records which lines and how many units arrived; Store
 * then checks the Return once: fit units go back on-hand on their original Batch (RETURN movement), Unfit units go to the Unfit list (off-count), the rest is
 * Missing goods. The Unfit list is UnfitService.
 */
@Injectable()
export class ReturnsService {
  constructor(
    private readonly db: PrismaService, private readonly stock: StockService, private readonly missing: MissingGoodsService, private readonly audit: AuditService,
    private readonly aggregates: AggregateService, private readonly redis: RedisService, private readonly customers: CustomersService,
  ) {}

  private async lateOn() {
    return (await this.db.setting.findUnique({ where: { key: LATE_RETURNS_KEY } }))?.value === true;
  }

  /** The order is his when it is on an accepted Handover of his Delivery partner. */
  private async owns(userId: string, orderId: string) {
    const partner = await this.db.deliveryPartner.findUnique({ where: { employeeId: userId }, select: { id: true } });
    return !!partner && !!(await this.db.handoverItem.findFirst({ where: { orderId, flagged: false, handover: { status: 'ACCEPTED', partnerId: partner.id } }, select: { id: true } }));
  }

  /** Staff who see orders see all of them; anyone else (a Delivery man) only the orders he carried, and gets a 404 for the rest. */
  async access(orderId: string, user: Who) {
    const found = await this.db.order.count({ where: { id: orderId } });
    if (!found || !(user.permissions.includes(P.ORDER_VIEW) || (await this.owns(user.id, orderId)))) throw new NotFoundException('Order not found');
  }

  async get(id: string) {
    const r = await this.db.return.findUnique({ where: { id }, include });
    if (!r) throw new NotFoundException('Return not found');
    return dto(r);
  }

  /** The `returns.reasons` setting. Edited in App settings, so a missing or malformed value is simply an empty list. */
  async reasons(): Promise<string[]> {
    const s = await this.db.setting.findUnique({ where: { key: RETURN_REASONS_KEY } });
    return Array.isArray(s?.value) ? s.value.filter((r): r is string => typeof r === 'string') : [];
  }

  /** Every Delivery partner (a deactivated one still has Returns), for the filter on the Returns page. */
  partners() { return this.db.deliveryPartner.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true } }); }

  /** The orders a partner carried (his accepted Handover) and, for Pathao, the ones booked with a Consignment: the rule of `deliveryPartnersOf`. */
  private async carriedBy(partnerId: string): Promise<Prisma.OrderWhereInput> {
    const carried: Prisma.OrderWhereInput = { handoverItems: { some: { flagged: false, handover: { status: 'ACCEPTED', partnerId } } } };
    if (!(await this.db.deliveryPartner.count({ where: { id: partnerId, courierCode: 'PATHAO' } }))) return carried;
    return { OR: [carried, { handoverItems: { none: { flagged: false, handover: { status: 'ACCEPTED' } } }, consignment: { isNot: null } }] };
  }

  private async where(f: ReturnFilter): Promise<Prisma.ReturnWhereInput> {
    const order: Prisma.OrderWhereInput[] = [];
    if (f.q) {
      const number = Number(/^(?:rp-)?(\d+)$/i.exec(f.q)?.[1]);
      const matches: Prisma.OrderWhereInput[] = [{ phone: { contains: f.q } }, { addresses: { some: { fullName: { contains: f.q, mode: 'insensitive' } } } }];
      if (number <= 2_147_483_647) matches.push({ number });
      order.push({ OR: matches });
    }
    if (f.partnerId) order.push(await this.carriedBy(f.partnerId));
    return {
      status: f.status, late: f.late,
      createdAt: f.from || f.to ? { gte: f.from ? dhakaStart(f.from) : undefined, lt: f.to ? dhakaStart(f.to, 86_400_000) : undefined } : undefined,
      lines: f.productId || f.variantId ? { some: { orderItem: { productId: f.productId, variantId: f.variantId } } } : undefined,
      order: order.length ? { AND: order } : undefined,
    };
  }

  /** Returns by the filters, newest first (`status=OPEN`: oldest first); `q` finds a phone, name or order number. */
  async list(q: ReturnFilter & { page: number; perPage: number }): Promise<Paginated<ReturnDTO>> {
    const where = await this.where(q);
    const [total, rows] = await Promise.all([
      this.db.return.count({ where }),
      this.db.return.findMany({ where, include, orderBy: [{ createdAt: q.status === 'OPEN' ? 'asc' : 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.perPage, take: q.perPage }),
    ]);
    return { items: rows.map(dto), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }

  /** Every Return the filters match, one CSV row per Return line (all lines of a matching Return), oldest first. No paging. */
  async exportCsv(f: ReturnFilter) {
    const rows = await this.db.return.findMany({
      where: await this.where(f), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { order: { select: { number: true, deliveryDate: true } }, lines: { orderBy: { id: 'asc' }, include: { orderItem: { select: { productName: true, variantName: true, sku: true, unitPrice: true } } } } },
    });
    const partners = await deliveryPartnersOf(this.db, [...new Set(rows.map((r) => r.orderId))]);
    const body = rows.flatMap((r) => r.lines.map((l) => [
      r.createdAt.toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }), orderNumber(r.order.number), r.order.deliveryDate?.toISOString().slice(0, 10), partners.get(r.orderId)?.name,
      l.orderItem.productName, l.orderItem.variantName, l.orderItem.sku, l.quantity, l.orderItem.unitPrice.toFixed(2), fromMinor(toMinor(l.orderItem.unitPrice.toFixed(2)) * l.quantity),
      l.fitQuantity, l.unfitQuantity, l.missingQuantity, r.late ? 'Yes' : 'No', r.reason, r.note,
    ]));
    return { rows: body.length, body: csv(['Received', 'Order', 'Delivery date', 'Delivery partner', 'Product', 'Variant', 'SKU', 'Qty', 'Unit price', 'Amount', 'Fit', 'Unfit', 'Missing', 'Late', 'Reason', 'Note'], body) };
  }

  /** An order's Returns and how many units each line can still take. */
  async forOrder(orderId: string): Promise<{ returns: ReturnDTO[]; room: ReturnRoomDTO }> {
    const order = await this.db.order.findUnique({ where: { id: orderId }, select: { id: true, status: true, items: { orderBy: { id: 'asc' }, select: { id: true, productName: true, variantName: true, sku: true, quantity: true, keptQuantity: true } } } });
    if (!order) throw new NotFoundException('Order not found');
    const [returns, room, late] = await Promise.all([this.db.return.findMany({ where: { orderId }, include, orderBy: { createdAt: 'desc' } }), rooms(this.db, order), this.lateOn()]);
    const reason = ['RETURNED', 'PARTIAL_DELIVERY'].includes(order.status) ? null : order.status === 'DELIVERED' ? (late ? null : 'Late returns are off, so a Delivered order takes no Return') : 'Only an order that was returned or partly delivered takes a Return';
    return {
      returns: returns.map(dto),
      room: { orderId, status: order.status, allowed: reason === null, reason, lines: order.items.map((i) => ({ itemId: i.id, name: i.productName, variant: i.variantName, sku: i.sku, keptQuantity: i.keptQuantity, room: reason === null ? room.get(i.id)!.room : 0, waiting: room.get(i.id)!.waiting })) },
    };
  }

  /**
   * Receives a Return. The order's lines are locked, so two people cannot receive the same units twice (the partial unique index on open Return lines is the
   * backstop). Where the outcome gave no kept quantity (Pathao, or an order moved by PATCH status) the entered quantity sets it, so Missing goods and the check
   * have a refused figure to work from. Returned means nothing kept on every line. For a Partial delivery, zero confirms a fully kept line; omission leaves it unknown.
   */
  async intake(orderId: string, input: ReturnIntakeInput, user: Who, ip?: string) {
    await this.access(orderId, user);
    if (!(await this.reasons()).includes(input.reason)) throw fieldError('reason', 'Choose one of the listed reasons');
    const late = await this.lateOn();
    try {
      const id = await this.db.$transaction((tx) => this.intakeIn(tx, orderId, input, user.id, late), { timeout: 30_000 });
      await this.audit.log(user.id, 'return.receive', 'Return', id, undefined, { orderId, lines: input.lines, reason: input.reason, note: input.note }, ip);
      return await this.get(id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A line of this order already has a Return waiting for the check');
      throw e;
    }
  }

  /** The intake itself, inside the caller's transaction. Returns the id of the new, unchecked Return. */
  private async intakeIn(tx: Tx, orderId: string, input: ReturnIntakeInput, userId: string, late: boolean) {
    // Same lock order as a Manager changing the outcome.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR NO KEY UPDATE`);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "OrderItem" WHERE "orderId" = ${orderId} ORDER BY id FOR UPDATE`);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: { orderBy: { id: 'asc' } } } });
    if (order.status === 'DELIVERED') { if (!late) throw new BadRequestException('Late returns are off, so a Delivered order takes no Return. Turn them on in App settings to receive one.'); }
    else if (!['RETURNED', 'PARTIAL_DELIVERY'].includes(order.status)) throw new BadRequestException('A Return can only be received for an order that was returned or partly delivered');
    const room = await rooms(tx, order);
    const entered = new Map<string, number>();
    input.lines.forEach((l, n) => {
      const item = order.items.find((i) => i.id === l.orderItemId);
      if (!item) throw fieldError(`lines.${n}.orderItemId`, 'A line does not belong to this order');
      if (entered.has(item.id)) throw fieldError(`lines.${n}.orderItemId`, 'A line is listed twice');
      entered.set(item.id, l.quantity);
      const r = room.get(item.id)!;
      if (r.waiting) throw fieldError(`lines.${n}.quantity`, `${item.productName} already has a Return waiting for the check`);
      if (l.quantity === 0 && (order.status !== 'PARTIAL_DELIVERY' || item.keptQuantity !== null)) throw fieldError(`lines.${n}.quantity`, 'Only enter zero for a Partial delivery line with no kept quantity yet');
      if (l.quantity > r.room) throw fieldError(`lines.${n}.quantity`, r.room > 0 ? `At most ${r.room} can still come back` : 'Nothing can still come back on this line');
    });
    const received = input.lines.filter((l) => l.quantity > 0);
    const ret = await tx.return.create({ data: { orderId, late: order.status === 'DELIVERED', reason: input.reason, note: input.note ?? null, createdById: userId, lines: { create: received } }, select: { id: true } });
    for (const item of order.items) {
      const n = entered.get(item.id);
      let kept: number | null = null;
      if (order.status === 'DELIVERED') { if (n) kept = (item.keptQuantity ?? item.quantity) - n; }
      else if (item.keptQuantity === null) {
        if (order.status === 'RETURNED') kept = 0;
        else if (n !== undefined) kept = room.get(item.id)!.room - n;
      }
      if (kept === null || kept === item.keptQuantity) continue;
      await tx.orderItem.update({ where: { id: item.id }, data: { keptQuantity: kept } });
      const fromValue = order.status === 'PARTIAL_DELIVERY' ? null : String(item.keptQuantity ?? item.quantity);
      item.keptQuantity = kept;
      await tx.orderLog.create({ data: { orderId, actorId: userId, field: 'keptQuantity', itemId: item.id, fromValue, toValue: String(kept), note: 'Return received' } });
    }
    // Pathao counts the full sale at delivery. Finalize it once, when even the last omitted line is known.
    if (order.status === 'PARTIAL_DELIVERY' && order.outcomeTotal === null && order.items.every((i) => i.keptQuantity !== null)) {
      const total = partialTotal(order, new Map(order.items.map((i) => [i.id, i.keptQuantity!])));
      const outcomeTotal = fromMinor(total);
      await tx.order.update({ where: { id: orderId }, data: { outcomeTotal } });
      if (order.paymentMethod === 'cod') await tx.payment.updateMany({ where: { orderId, provider: 'cod' }, data: { amount: outcomeTotal } });
      await this.customers.lowerSpent(tx, order.userId, fromMinor(toMinor(order.grandTotal.toFixed(2)) - total));
    }
    const what = received.map((l) => `${l.quantity} x ${order.items.find((i) => i.id === l.orderItemId)!.productName}`).join(', ');
    await tx.orderLog.create({ data: { orderId, actorId: userId, field: 'return', toValue: 'received', note: `${order.status === 'DELIVERED' ? 'Late return' : 'Return'} received: ${what}. Reason: ${input.reason}${input.note ? `. ${input.note}` : ''}` } });
    return ret.id;
  }

  /**
   * Goods are at the store: received and checked in one transaction, so the fit units are in stock at once. Units that are not here are not charged to anybody;
   * they stay expected back until they come or Store records them as Missing goods.
   */
  async receive(orderId: string, input: ReturnReceiveInput, user: Who, ip?: string) {
    await this.access(orderId, user);
    if (!(await this.reasons()).includes(input.reason)) throw fieldError('reason', 'Choose one of the listed reasons');
    input.lines.forEach((l, n) => {
      if (l.opened && l.fit > 0) throw fieldError(`lines.${n}.fit`, 'Opened goods are always Unfit');
      if (l.unfit > 0 && !l.opened && !l.reason) throw fieldError(`lines.${n}.reason`, 'Give a reason for the Unfit units');
    });
    const late = await this.lateOn(); const products = new Set<string>(); let id: string;
    try {
      id = await this.db.$transaction(async (tx) => {
        const made = await this.intakeIn(tx, orderId, { lines: input.lines.map((l) => ({ orderItemId: l.orderItemId, quantity: l.fit + l.unfit })), reason: input.reason, note: input.note }, user.id, late);
        const lines = await tx.returnLine.findMany({ where: { returnId: made }, select: { id: true, orderItemId: true } });
        await this.checkIn(tx, made, { lines: lines.map((x) => { const l = input.lines.find((y) => y.orderItemId === x.orderItemId)!; return { lineId: x.id, fit: l.fit, unfit: l.unfit, opened: l.opened, reason: l.reason }; }) }, user.id, products);
        return made;
      }, { timeout: 30_000 });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('A line of this order already has a Return waiting for the check');
      throw e;
    }
    await this.audit.log(user.id, 'return.receive', 'Return', id, undefined, { orderId, lines: input.lines, reason: input.reason, note: input.note, checked: true }, ip);
    await this.refresh(products);
    return this.get(id);
  }

  /** Orders with returned goods not in stock yet: refused units no Return or Missing goods row accounts for, or a Return waiting for the check. The rule of `rooms`, in SQL. */
  private pendingSql(q?: string) {
    const number = Number(/^(?:rp-)?(\d+)$/i.exec(q ?? '')?.[1] ?? NaN); const like = `%${(q ?? '').replace(/[\\%_]/g, '\\$&')}%`;
    const found = q ? Prisma.sql`AND (o.phone LIKE ${like} OR EXISTS (SELECT 1 FROM "OrderAddress" a WHERE a."orderId" = o.id AND a."fullName" ILIKE ${like}) ${number <= 2_147_483_647 ? Prisma.sql`OR o.number = ${number}` : Prisma.empty})` : Prisma.empty;
    return Prisma.sql`FROM "Order" o WHERE (
      EXISTS (SELECT 1 FROM "Return" r WHERE r."orderId" = o.id AND r.status = 'OPEN')
      OR (o.status IN ('RETURNED', 'PARTIAL_DELIVERY') AND EXISTS (SELECT 1 FROM "OrderItem" i WHERE i."orderId" = o.id AND i.quantity - coalesce(i."keptQuantity", 0)
        - coalesce((SELECT sum(m.quantity) FROM "MissingGoods" m WHERE m."orderItemId" = i.id), 0)
        - coalesce((SELECT sum(coalesce(l."fitQuantity", 0) + coalesce(l."unfitQuantity", 0)) FROM "ReturnLine" l WHERE l."orderItemId" = i.id), 0) > 0))
    ) ${found}`;
  }

  async pendingCount(q?: string) { return Number((await this.db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n ${this.pendingSql(q)}`))[0].n); }

  /** The Return pending list, the longest waiting first. */
  async pending(q: { q?: string; page: number; perPage: number }): Promise<Paginated<PendingReturnDTO>> {
    const [total, found] = await Promise.all([this.pendingCount(q.q), this.db.$queryRaw<{ id: string; at: Date }[]>(Prisma.sql`
      SELECT o.id, coalesce((SELECT max(h."createdAt") FROM "OrderStatusHistory" h WHERE h."orderId" = o.id AND h."toStatus" IN ('RETURNED', 'PARTIAL_DELIVERY', 'DELIVERED')), o."placedAt") AS at
      ${this.pendingSql(q.q)} ORDER BY at, o.id LIMIT ${q.perPage} OFFSET ${(q.page - 1) * q.perPage}`)]);
    const ids = found.map((f) => f.id);
    const [orders, partners] = await Promise.all([
      this.db.order.findMany({ where: { id: { in: ids } }, select: {
        id: true, number: true, status: true, phone: true, customDeliveryManName: true, customDeliveryManPhone: true, addresses: { where: { type: 'SHIPPING' }, take: 1, select: { fullName: true } },
        items: { orderBy: { id: 'asc' }, select: { id: true, productName: true, variantName: true, sku: true, quantity: true, keptQuantity: true } },
        returns: { where: { status: 'OPEN' }, include, orderBy: { createdAt: 'asc' } },
      } }),
      deliveryPartnersOf(this.db, ids),
    ]);
    const items: PendingReturnDTO[] = [];
    for (const { id, at } of found) {
      const o = orders.find((x) => x.id === id); if (!o) continue;
      const room = await rooms(this.db, o); const partner = partners.get(id); const name = partner?.name ?? o.customDeliveryManName;
      items.push({
        orderId: id, orderNumber: orderNumber(o.number), status: o.status, customerName: o.addresses[0]?.fullName ?? '', phone: o.phone, returnedAt: at.toISOString(), carrier: name ? { name, phone: o.customDeliveryManPhone } : null,
        // A Delivered order is here only for its late Return: nothing else of it is expected back.
        lines: o.items.map((i) => ({ itemId: i.id, name: i.productName, variant: i.variantName, sku: i.sku, keptQuantity: i.keptQuantity, room: o.status === 'DELIVERED' ? 0 : room.get(i.id)!.room, waiting: room.get(i.id)!.waiting })),
        open: o.returns.map(dto),
      });
    }
    return { items, total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }

  private async refresh(products: Set<string>) {
    if (!products.size) return;
    for (const p of products) await this.aggregates.refreshProduct(p);
    await this.redis.invalidate('products');
  }

  /**
   * Store checks a Return, once. Per line: `fit` units go back on-hand on the Batch(es) the order took them from (RETURN movements), `unfit` units become Unfit
   * items per Batch (never counted in on-hand). Missing units on a late Return stay with the Customer; otherwise they become Missing goods.
   * Lock all lines as intake does, before variants as in Missing goods. Checks on different lines share the order's late value and counts.
   */
  async check(id: string, input: ReturnCheckInput, actorId: string, ip?: string) {
    const products = new Set<string>();
    const orderId = await this.db.$transaction((tx) => this.checkIn(tx, id, input, actorId, products), { timeout: 30_000 });
    await this.audit.log(actorId, 'return.check', 'Return', id, { status: 'OPEN' }, { status: 'CHECKED', orderId, lines: input.lines }, ip);
    await this.refresh(products);
    return this.get(id);
  }

  /** The check itself, inside the caller's transaction. Adds the products whose stock changed to `products` and returns the order's id. */
  private async checkIn(tx: Tx, id: string, input: ReturnCheckInput, actorId: string, products: Set<string>) {
    const summary: string[] = [];
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "OrderItem" WHERE "orderId" = (SELECT "orderId" FROM "Return" WHERE id = ${id}) ORDER BY id FOR UPDATE`);
    const won = await tx.return.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CHECKED', checkedById: actorId, checkedAt: new Date() } });
    if (!won.count) throw (await tx.return.count({ where: { id } })) ? new ConflictException('This Return was already checked') : new NotFoundException('Return not found');
    const ret = await tx.return.findUniqueOrThrow({ where: { id }, include: { order: { select: { number: true } }, lines: { orderBy: { id: 'asc' }, include: { orderItem: true } } } });
    const given = new Map(input.lines.map((l) => [l.lineId, l]));
    if (given.size !== input.lines.length) throw fieldError('lines', 'A line is listed twice');
    input.lines.forEach((l, n) => {
      const line = ret.lines.find((x) => x.id === l.lineId);
      if (!line) throw fieldError(`lines.${n}.lineId`, 'A line does not belong to this Return');
      if (l.fit + l.unfit > line.quantity) throw fieldError(`lines.${n}.fit`, `Fit and Unfit together cannot be more than the ${line.quantity} received`);
      if (l.opened && l.fit > 0) throw fieldError(`lines.${n}.fit`, 'Opened goods are always Unfit');
      if (l.unfit > 0 && !l.opened && !l.reason) throw fieldError(`lines.${n}.reason`, 'Give a reason for the Unfit units');
    });
    if (given.size !== ret.lines.length) throw fieldError('lines', 'Check every line of the Return');
    const tracked = new Map((await this.stock.lock(tx, ret.lines.flatMap((l) => (l.orderItem.variantId ? [l.orderItem.variantId] : [])))).map((r) => [r.variantId, r.trackInventory]));
    const number = orderNumber(ret.order.number);
    for (const line of ret.lines) {
      const g = given.get(line.id)!;
      const item = line.orderItem;
      const missing = line.quantity - g.fit - g.unfit;
      const reason = g.unfit > 0 ? (g.opened ? (g.reason ?? OPENED_REASON) : g.reason!) : null;
      if (item.variantId && tracked.get(item.variantId) && g.fit + g.unfit > 0) {
        const recorded = (await tx.missingGoods.aggregate({ where: { orderItemId: item.id }, _sum: { quantity: true } }))._sum.quantity ?? 0;
        const skip = recorded + (await returnedUnits(tx, item.id)) - line.quantity;
        const batches = await this.stock.soldFrom(tx, item.variantId, ret.orderId, item.batchId, item.quantity);
        if (!batches.length) throw new ConflictException(`${item.productName} has no Batch to take the returned stock back into`);
        if (g.fit) {
          await this.stock.restock(tx, { variantId: item.variantId, parts: spread(batches, skip, g.fit), referenceId: id, note: `Return of ${number}: fit`, actorId });
          if (item.productId) products.add(item.productId);
        }
        for (const p of spread(batches, skip + g.fit, g.unfit)) await tx.unfitItem.create({ data: { variantId: item.variantId, batchId: p.batchId, orderId: ret.orderId, returnLineId: line.id, quantity: p.quantity, remaining: p.quantity, reason: reason! } });
      }
      await tx.returnLine.update({ where: { id: line.id }, data: { open: false, fitQuantity: g.fit, unfitQuantity: g.unfit, missingQuantity: missing, opened: g.opened, unfitReason: reason } });
      if (missing > 0 && ret.late) {
        // A late return that came back short: the Customer still holds those units (nothing was refused at the door), so no Missing goods; the kept quantity goes back up.
        await tx.orderItem.update({ where: { id: item.id }, data: { keptQuantity: { increment: missing } } });
        await tx.orderLog.create({ data: { orderId: ret.orderId, actorId, field: 'keptQuantity', itemId: item.id, fromValue: String(item.keptQuantity ?? item.quantity), toValue: String((item.keptQuantity ?? item.quantity) + missing), note: `Late return of ${number} came back short` } });
      } else if (missing > 0) await this.missing.recordIn(tx, ret.orderId, { orderItemId: item.id, quantity: missing, note: `Not brought back with the Return of ${number}` }, actorId);
      summary.push(`${item.productName}: fit ${g.fit}, unfit ${g.unfit}, missing ${missing}`);
    }
    if (ret.late) await this.lateCounts(tx, id, ret.orderId);
    await tx.orderLog.create({ data: { orderId: ret.orderId, actorId, field: 'return', fromValue: 'received', toValue: 'checked', note: `Return checked. ${summary.join('; ')}` } });
    return ret.orderId;
  }

  /**
   * Deduct the change in the order's checked late value, so rounding across Returns matches the report.
   * Intake already reduced kept quantities for OPEN Returns. Only the final check can turn Delivered into Returned,
   * after any shortfall has been restored. Success rate is delivered / (delivered + returned).
   */
  private async lateCounts(tx: Tx, returnId: string, orderId: string) {
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: {
      userId: true, items: { select: { keptQuantity: true } },
      _count: { select: { returns: { where: { late: true, status: 'OPEN' } } } },
    } });
    if (!order.userId) return;
    const checked = Prisma.sql`AND rt.status = 'CHECKED'`;
    const [r] = await tx.$queryRaw<{ value: bigint }[]>(Prisma.sql`SELECT coalesce(${lateReturnMinor(Prisma.sql`o`, checked)}, 0) - coalesce(${lateReturnMinor(Prisma.sql`o`, Prisma.sql`${checked} AND rt.id <> ${returnId}`)}, 0) AS value FROM "Order" o WHERE o.id = ${orderId}`);
    if (Number(r.value) > 0) await this.customers.lowerSpent(tx, order.userId, fromMinor(Number(r.value)));
    if (!order._count.returns && order.items.every((i) => i.keptQuantity === 0)) {
      await this.customers.reverse(tx, order.userId, 'DELIVERED');
      await this.customers.record(tx, order.userId, 'RETURNED');
    }
  }
}
