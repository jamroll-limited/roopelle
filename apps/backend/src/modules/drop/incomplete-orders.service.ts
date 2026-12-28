import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, manualOrderSchema, type IncompleteCheckoutInput, type IncompleteConvertInput, type IncompleteOrderStatus, type SessionUserDTO } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import type { AppRequest } from '../../common/auth.js';
import { Prisma, type CustomerTag } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { CartService, type CartRow } from '../cart/cart.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { OrdersService, orderNumber } from '../orders/orders.service.js';
import { DropService } from './drop.service.js';
import { LEAD_WINDOW_MS, OPEN_LEAD } from './leads.js';

/** Within this time of the last change the customer may still be on the checkout page. */
export const RECENT_MS = 3 * 60_000;
/** Orders that brought in no money are left out of the recovered amount, as in Drop batches. */
const NOT_A_SALE = ['CANCELLED', 'REJECTED'] as const;

/** One line of the saved cart, priced by the server when the customer last changed something. */
export interface LeadItem { variantId: string; productId: string; productName: string; variantName: string | null; sku: string | null; imageUrl: string | null; unitPrice: string; quantity: number; lineTotal: string }
export interface LeadCall { id: string; callerId: string; callerName: string; outcome: string; note: string; screenshot: string | null; calledAt: Date }
export interface LeadCustomer { id: string; name: string; tag: CustomerTag; ordersCount: number; deliveredCount: number; returnedCount: number }
export interface LeadView {
  id: string; phone: string; fullName: string | null; email: string | null; line1: string | null; area: string | null; district: string | null;
  policeStationId: string | null; policeStationName: string | null; customerNote: string | null; paymentMethod: string | null; packagingName: string | null; couponCode: string | null;
  items: LeadItem[]; subtotal: string; discountTotal: string; grandTotal: string; status: IncompleteOrderStatus; isRecent: boolean;
  callerId: string | null; callerName: string | null;
  convertedOrder: { id: string; orderNumber: string; status: string; grandTotal: string } | null; convertedByName: string | null; selfConverted: boolean; convertedAt: Date | null;
  dismissReason: string | null; dismissedByName: string | null; dismissedAt: Date | null; lastActivityAt: Date; createdAt: Date;
  calls: LeadCall[]; customer: LeadCustomer | null;
}
export interface LeadFilter { status: IncompleteOrderStatus | 'ALL'; q?: string; callerId?: string; from?: string; to?: string; mine?: boolean; page: number; perPage: number }

const name = { select: { name: true } } as const;
const leadInclude = {
  caller: name, convertedBy: name, dismissedBy: name, policeStation: name,
  convertedOrder: { select: { id: true, number: true, status: true, grandTotal: true } },
  calls: { orderBy: [{ calledAt: 'asc' }, { id: 'asc' }], include: { caller: name } },
} satisfies Prisma.IncompleteOrderInclude;
type LeadRow = Prisma.IncompleteOrderGetPayload<{ include: typeof leadInclude }>;

const itemsOf = (l: { items: Prisma.JsonValue }) => l.items as unknown as LeadItem[];
/** The same products in the same quantities, whatever the order they were added in. */
const signature = (items: { variantId: string; quantity: number }[]) => items.map((i) => `${i.variantId}:${i.quantity}`).sort().join('|');
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
const dhakaMidnight = (day: string, plusDays = 0) => new Date(Date.parse(`${day}T00:00:00+06:00`) + plusDays * 86_400_000);

/**
 * Incomplete orders: checkouts customers started and left. The storefront saves them while the customer types, callers follow
 * them up, and accepting one creates a normal manual order. Closing on a real checkout is in leads.ts.
 */
@Injectable()
export class IncompleteOrdersService {
  constructor(private readonly db: PrismaService, private readonly audit: AuditService, private readonly storage: StorageService, private readonly carts: CartService, private readonly customers: CustomersService, private readonly orders: OrdersService, private readonly drop: DropService) {}

  /**
   * Saves what the customer has typed so far, with the cart as the server prices it. Nothing is saved without a valid phone and a cart with items.
   * Repeated edits update the open record of this cart, or of this phone in the last 24 hours. The cart row is locked, as in checkout, so a late
   * save cannot bring back a record that a placed order just closed: it finds the cart empty. Everything is read and priced before the lock, because
   * placing the order waits for that lock.
   */
  async capture(req: AppRequest, b: IncompleteCheckoutInput): Promise<{ saved: boolean }> {
    const phone = this.customers.phoneKey(b.phone);
    if (phone?.length !== 11) return { saved: false }; // exactly 01XXXXXXXXX: a doubled country code is not a number to call
    const signedIn = req.user && !req.user.isStaff ? req.user.id : undefined;
    const [seen, station, owner] = await Promise.all([
      this.carts.find(req),
      b.policeStationId ? this.db.policeStation.findFirst({ where: { id: b.policeStationId, isActive: true }, select: { id: true, district: { select: { name: true } } } }) : null,
      signedIn ? null : this.db.user.findFirst({ where: { isStaff: false, OR: [{ phoneKey: phone }, { extraPhones: { some: { phoneKey: phone } } }] }, select: { id: true } }),
    ]);
    if (!seen?.items.length) return { saved: false };
    const customer = signedIn ?? owner?.id;
    const placeOf = (cart: CartRow) => (station ? { district: station.district.name, policeStationId: station.id } : { district: b.district ?? cart.district, policeStationId: b.policeStationId === undefined ? cart.policeStationId : null });
    const price = (cart: CartRow, tx?: Tx) => this.carts.quote({ ...cart, ...placeOf(cart), packagingOptionId: b.packagingOptionId ?? cart.packagingOptionId }, { userId: signedIn, email: b.email, phone }, tx);
    const ready = await price(seen);
    const saved = await this.db.$transaction(async (tx) => {
      const cart = await this.carts.lock(tx, seen);
      if (!cart?.items.length) return false;
      if (await this.settledByStaff(tx, phone, cart.items)) return false;
      const place = placeOf(cart); const q = cart === seen ? ready : await price(cart, tx);
      const items: LeadItem[] = q.lines.map(({ item, unit, line }) => ({
        variantId: item.variantId, productId: item.variant.productId, productName: item.variant.product.name, variantName: item.variant.name, sku: item.variant.sku,
        imageUrl: (item.variant.image ?? item.variant.product.images[0])?.url ?? null, unitPrice: fromMinor(unit), quantity: item.quantity, lineTotal: fromMinor(line),
      }));
      const data = {
        cartId: cart.id, userId: customer ?? null, phone, fullName: b.fullName, email: b.email, line1: b.line1, area: b.area, ...place, customerNote: b.customerNote, paymentMethod: b.paymentMethod,
        packagingOptionId: q.packaging?.id ?? null, couponCode: q.coupon?.ok ? q.coupon.code : null, items: items as unknown as Prisma.InputJsonValue,
        subtotal: fromMinor(q.subtotal), discountTotal: fromMinor(q.discount), grandTotal: fromMinor(q.total), ip: req.ip, lastActivityAt: new Date(),
      };
      const open = { status: { in: OPEN_LEAD } };
      const lead = (await tx.incompleteOrder.findFirst({ where: { ...open, cartId: cart.id }, select: { id: true } }))
        ?? (await tx.incompleteOrder.findFirst({ where: { ...open, phone, lastActivityAt: { gte: new Date(Date.now() - LEAD_WINDOW_MS) } }, orderBy: { lastActivityAt: 'desc' }, select: { id: true } }));
      if (!lead) { await tx.incompleteOrder.create({ data }); return true; }
      // Staff may close it at this very moment; then their answer stands.
      return (await tx.incompleteOrder.updateMany({ where: { id: lead.id, ...open }, data })).count > 0;
    }, { timeout: 15_000 });
    return { saved };
  }

  /** Staff converted or dismissed this phone's checkout in the last 24 hours and the cart is still the same: do not send it back to them. */
  private async settledByStaff(tx: Tx, phone: string, items: { variantId: string; quantity: number }[]) {
    const since = new Date(Date.now() - LEAD_WINDOW_MS);
    const closed = await tx.incompleteOrder.findMany({ where: { phone, OR: [{ status: 'CONVERTED', convertedById: { not: null }, convertedAt: { gte: since } }, { status: 'DISMISSED', dismissedById: { not: null }, dismissedAt: { gte: since } }] }, select: { items: true } });
    return closed.some((l) => signature(itemsOf(l)) === signature(items));
  }

  async list(f: LeadFilter, actorId: string) {
    const callerId = f.mine ? actorId : f.callerId;
    const digits = f.q?.replace(/\D/g, '').replace(/^88(?=01)/, '');
    const scope: Prisma.IncompleteOrderWhereInput = {
      ...(callerId && { callerId }),
      ...((f.from || f.to) && { lastActivityAt: { ...(f.from && { gte: dhakaMidnight(f.from) }), ...(f.to && { lt: dhakaMidnight(f.to, 1) }) } }),
      ...(f.q && { OR: [{ fullName: { contains: f.q, mode: 'insensitive' } }, ...(digits ? [{ phone: { contains: digits } }] : [])] }),
    };
    const where: Prisma.IncompleteOrderWhereInput = f.status === 'ALL' ? scope : { ...scope, status: f.status };
    const [total, rows, summary, outcomes, callers] = await Promise.all([
      this.db.incompleteOrder.count({ where }),
      this.db.incompleteOrder.findMany({ where, include: leadInclude, orderBy: [{ lastActivityAt: 'desc' }, { id: 'asc' }], skip: (f.page - 1) * f.perPage, take: f.perPage }),
      this.summary(scope), this.drop.outcomes(), this.drop.callers(),
    ]);
    return { items: await this.views(rows), total, page: f.page, perPage: f.perPage, totalPages: Math.max(1, Math.ceil(total / f.perPage)), summary, outcomes, callers };
  }

  /**
   * The numbers above the list, for the same filters except the status. Converted, amount and rate are the callers' work only: nearly every normal
   * checkout is saved here on its way, so those are counted apart as `selfCompletedCount`, and the duplicates they left behind as `duplicateCount`; `total` has neither.
   */
  private async summary(scope: Prisma.IncompleteOrderWhereInput) {
    const count = (w: Prisma.IncompleteOrderWhereInput) => this.db.incompleteOrder.count({ where: { AND: [scope, w] } });
    const byStaff: Prisma.IncompleteOrderWhereInput = { status: 'CONVERTED', convertedById: { not: null } };
    const [newCount, contactedCount, convertedCount, selfCompletedCount, dismissedCount, duplicateCount, sum] = await Promise.all([
      count({ status: 'NEW' }), count({ status: 'CONTACTED' }), count(byStaff), count({ status: 'CONVERTED', convertedById: null }), count({ status: 'DISMISSED', dismissedById: { not: null } }), count({ status: 'DISMISSED', dismissedById: null }),
      this.db.order.aggregate({ where: { status: { notIn: [...NOT_A_SALE] }, incompleteOrder: { is: { AND: [scope, byStaff] } } }, _sum: { grandTotal: true } }),
    ]);
    const total = newCount + contactedCount + convertedCount + dismissedCount;
    return { total, newCount, contactedCount, convertedCount, dismissedCount, selfCompletedCount, duplicateCount, convertedAmount: sum._sum.grandTotal?.toFixed(2) ?? '0.00', conversionRate: pct(convertedCount, total) };
  }

  /** NEW records whose customer has left the page, for the menu badge. */
  async readyCount() {
    return { count: await this.db.incompleteOrder.count({ where: { status: 'NEW', lastActivityAt: { lt: new Date(Date.now() - RECENT_MS) } } }) };
  }

  /** One record with each line's price and stock right now. `current` is null when the product is no longer sold. */
  async detail(id: string) {
    const lead = await this.view(id);
    const now = new Map((await this.orders.variantsById(lead.items.map((i) => i.variantId))).map((v) => [v.id, v]));
    return { ...lead, items: lead.items.map((i) => ({ ...i, current: now.get(i.variantId) ?? null })) };
  }

  /** Records a call. The first one moves NEW to CONTACTED and gives an unassigned record to whoever called. */
  async call(id: string, b: { outcome: string; note: string }, screenshot: Buffer | undefined, actorId: string, ip?: string) {
    await this.assertOpen(id);
    if (!(await this.drop.outcomes()).includes(b.outcome)) throw new BadRequestException('Choose an outcome from the list in App settings');
    const screenshotKey = screenshot ? (await this.storage.putImage(screenshot, 'drop')).storageKey : null;
    await this.db.$transaction(async (tx) => {
      const r = await tx.incompleteOrder.updateMany({ where: { id, status: { in: OPEN_LEAD } }, data: { status: 'CONTACTED' } });
      if (!r.count) throw this.closed();
      await tx.incompleteOrder.updateMany({ where: { id, callerId: null }, data: { callerId: actorId } });
      const call = await tx.incompleteOrderCall.create({ data: { incompleteOrderId: id, callerId: actorId, outcome: b.outcome, note: b.note, screenshotKey } });
      await this.audit.log(actorId, 'incomplete.call', 'IncompleteOrder', id, undefined, call, ip, tx);
    }).catch(async (e) => {
      if (screenshotKey) await this.storage.remove(screenshotKey).catch(() => undefined);
      throw e;
    });
    return this.view(id);
  }

  async assign(id: string, callerId: string, actorId: string, ip?: string) {
    const lead = await this.assertOpen(id);
    if (!(await this.drop.callers()).some((c) => c.id === callerId)) throw new BadRequestException('Choose active staff who can make Drop calls');
    if (lead.callerId !== callerId) {
      const r = await this.db.incompleteOrder.updateMany({ where: { id, status: { in: OPEN_LEAD } }, data: { callerId } });
      if (!r.count) throw this.closed();
      await this.audit.log(actorId, 'incomplete.assign', 'IncompleteOrder', id, { callerId: lead.callerId }, { callerId }, ip);
    }
    return this.view(id);
  }

  async dismiss(id: string, reason: string, actorId: string, ip?: string) {
    const lead = await this.assertOpen(id);
    const r = await this.db.incompleteOrder.updateMany({ where: { id, status: { in: OPEN_LEAD } }, data: { status: 'DISMISSED', dismissReason: reason, dismissedById: actorId, dismissedAt: new Date() } });
    if (!r.count) throw this.closed();
    await this.audit.log(actorId, 'incomplete.dismiss', 'IncompleteOrder', id, { status: lead.status }, { status: 'DISMISSED', reason }, ip);
    return this.view(id);
  }

  /**
   * Accepts it as an order through the manual order workflow (Phone, cash on delivery). The order and the CONVERTED mark are written in one
   * transaction, so two people cannot both make an order from it. A dismissed record can be accepted too: the customer may call back.
   * With `confirm`, short stock leaves the order saved as Pending (409 with `saved`), exactly like a manual order.
   */
  async convert(id: string, b: IncompleteConvertInput, user: SessionUserDTO, ip?: string) {
    const actorId = user.id;
    const lead = await this.db.incompleteOrder.findUnique({ where: { id }, include: { convertedOrder: { select: { number: true } } } });
    if (!lead) throw new NotFoundException('Incomplete order not found');
    if (lead.status === 'CONVERTED') throw this.converted(lead.convertedOrder?.number);
    const email = b.email === undefined ? lead.email : b.email;
    const merged = manualOrderSchema.safeParse({
      phone: b.phone ?? lead.phone, name: b.fullName ?? lead.fullName ?? '', policeStationId: b.policeStationId ?? lead.policeStationId ?? '', line1: b.line1 ?? lead.line1 ?? '',
      items: b.items ?? itemsOf(lead).map((i) => ({ variantId: i.variantId, quantity: i.quantity })), discount: b.discount ?? '0', deliveryCharge: b.deliveryCharge, source: 'PHONE', confirm: b.confirm,
      email: email || undefined, area: (b.area ?? lead.area) || undefined, customerNote: (b.customerNote ?? lead.customerNote) || undefined,
    });
    if (!merged.success) throw new BadRequestException({ message: 'Validation failed', errors: merged.error.issues.map((i) => ({ path: i.path.join('.').replace(/^name$/, 'fullName'), message: i.message })) });
    const log = (action: string, orderId: string, after: object) => this.audit.log(actorId, action, 'Order', orderId, undefined, after, ip);
    return this.orders.enterManual(user, merged.data, log, async (tx, order) => {
      const r = await tx.incompleteOrder.updateMany({ where: { id, status: { not: 'CONVERTED' } }, data: { status: 'CONVERTED', convertedOrderId: order.id, convertedById: actorId, convertedAt: new Date(), dismissReason: null, dismissedById: null, dismissedAt: null } });
      if (!r.count) throw this.converted();
      await this.audit.log(actorId, 'incomplete.convert', 'IncompleteOrder', id, { status: lead.status, dismissReason: lead.dismissReason }, { status: 'CONVERTED', orderId: order.id, orderNumber: order.orderNumber, grandTotal: order.grandTotal }, ip, tx);
    }).catch(async (e) => {
      // Two people accepting a brand-new customer at once collide on creating that Customer first; the one who lost gets the same answer as any late click.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && (await this.db.incompleteOrder.count({ where: { id, status: 'CONVERTED' } }))) throw this.converted();
      throw e;
    });
  }

  private closed() { return new ConflictException('This incomplete order is already closed. Reload to see what happened.'); }
  private converted(number?: number) { return new ConflictException(number ? `This is already order ${orderNumber(number)}` : 'This incomplete order was already converted'); }
  private async assertOpen(id: string) {
    const lead = await this.db.incompleteOrder.findUnique({ where: { id }, select: { status: true, callerId: true } });
    if (!lead) throw new NotFoundException('Incomplete order not found');
    if (!OPEN_LEAD.includes(lead.status)) throw this.closed();
    return lead;
  }
  private async view(id: string): Promise<LeadView> {
    const row = await this.db.incompleteOrder.findUnique({ where: { id }, include: leadInclude });
    if (!row) throw new NotFoundException('Incomplete order not found');
    return (await this.views([row]))[0]!;
  }

  /** Adds the Customer who has each phone now (main or linked number) and the packaging name. Storage keys and the IP address never leave the server. */
  private async views(rows: LeadRow[]): Promise<LeadView[]> {
    const phones = [...new Set(rows.map((r) => r.phone))]; const packIds = [...new Set(rows.flatMap((r) => r.packagingOptionId ?? []))];
    const [users, packs] = await Promise.all([
      phones.length ? this.db.user.findMany({ where: { isStaff: false, OR: [{ phoneKey: { in: phones } }, { extraPhones: { some: { phoneKey: { in: phones } } } }] }, select: { id: true, name: true, phoneKey: true, tag: true, ordersCount: true, deliveredCount: true, returnedCount: true, extraPhones: { select: { phoneKey: true } } } }) : [],
      packIds.length ? this.db.packagingOption.findMany({ where: { id: { in: packIds } }, select: { id: true, name: true } }) : [],
    ]);
    const byPhone = new Map(users.flatMap(({ phoneKey, extraPhones, ...u }) => [phoneKey, ...extraPhones.map((p) => p.phoneKey)].map((p): [string | null, LeadCustomer] => [p, u])));
    const pack = new Map(packs.map((p) => [p.id, p.name])); const recent = Date.now() - RECENT_MS;
    return rows.map((r) => ({
      id: r.id, phone: r.phone, fullName: r.fullName, email: r.email, line1: r.line1, area: r.area, district: r.district, policeStationId: r.policeStationId, policeStationName: r.policeStation?.name ?? null,
      customerNote: r.customerNote, paymentMethod: r.paymentMethod, packagingName: r.packagingOptionId ? pack.get(r.packagingOptionId) ?? null : null, couponCode: r.couponCode,
      items: itemsOf(r), subtotal: r.subtotal.toFixed(2), discountTotal: r.discountTotal.toFixed(2), grandTotal: r.grandTotal.toFixed(2),
      status: r.status, isRecent: OPEN_LEAD.includes(r.status) && r.lastActivityAt.getTime() >= recent, callerId: r.callerId, callerName: r.caller?.name ?? null,
      convertedOrder: r.convertedOrder && { id: r.convertedOrder.id, orderNumber: orderNumber(r.convertedOrder.number), status: r.convertedOrder.status, grandTotal: r.convertedOrder.grandTotal.toFixed(2) },
      convertedByName: r.convertedBy?.name ?? null, selfConverted: r.status === 'CONVERTED' && !r.convertedById, convertedAt: r.convertedAt,
      dismissReason: r.dismissReason, dismissedByName: r.dismissedBy?.name ?? null, dismissedAt: r.dismissedAt, lastActivityAt: r.lastActivityAt, createdAt: r.createdAt,
      calls: r.calls.map((k) => ({ id: k.id, callerId: k.callerId, callerName: k.caller.name, outcome: k.outcome, note: k.note, screenshot: k.screenshotKey?.split('/').pop() ?? null, calledAt: k.calledAt })),
      customer: byPhone.get(r.phone) ?? null,
    }));
  }
}
