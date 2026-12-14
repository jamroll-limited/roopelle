import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { DeliveryOrderDTO, DeliveryOutcomeInput, OutcomeLineDTO } from '@roopelle/shared';
import { AuditService } from '../../common/audit.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { verifiedAdvances } from '../orders/advances.js';
import { OrdersService, orderNumber } from '../orders/orders.service.js';
import { OUTCOME_STATUSES } from '../orders/outcome.js';
import { cashToCollect } from '../orders/packing.service.js';

export const deliveryInclude = {
  items: { orderBy: { id: 'asc' }, include: { missingGoods: { select: { quantity: true } } } },
  addresses: { where: { type: 'SHIPPING' }, take: 1, include: { policeStation: { select: { name: true } } } },
  advances: verifiedAdvances,
} satisfies Prisma.OrderInclude;
type Row = Prisma.OrderGetPayload<{ include: typeof deliveryInclude }>;

/** One order line as the Delivery man and Store see it: refused is what the Customer did not keep, missing is what Store recorded as not brought back. */
export function outcomeLine(i: Row['items'][number]): OutcomeLineDTO {
  return {
    itemId: i.id, name: i.productName, variant: i.variantName, sku: i.sku, unitPrice: i.unitPrice.toFixed(2), quantity: i.quantity, keptQuantity: i.keptQuantity,
    refused: i.keptQuantity === null ? 0 : i.quantity - i.keptQuantity, missing: i.missingGoods.reduce((s, m) => s + m.quantity, 0),
  };
}

function dto(o: Row): DeliveryOrderDTO {
  const a = o.addresses[0];
  return {
    id: o.id, orderNumber: orderNumber(o.number), invoiceNumber: o.invoiceNumber, status: o.status, customerName: a?.fullName ?? '', phone: a?.phone ?? o.phone,
    address: a ? [a.line1, a.line2, a.area, a.city, a.district, a.postcode].filter(Boolean).join(', ') : '', policeStation: a?.policeStation?.name ?? null,
    paymentStatus: o.paymentStatus, cashToCollect: cashToCollect(o), outcomeTotal: o.outcomeTotal?.toFixed(2) ?? null, cashCollected: o.cashCollected?.toFixed(2) ?? null,
    outcomeAt: o.outcomeAt?.toISOString() ?? null, lines: o.items.map(outcomeLine),
  };
}

const ACTIVE = ['HANDED_OVER', ...OUTCOME_STATUSES];

/**
 * The Delivery man's orders and what he reports for them. An order is his when it is on an accepted Handover of his Delivery partner (a parcel he
 * flagged never was). The outcome itself is written by OrdersService (`recordOutcomeIn`), so the status change, Order log and Customer counts commit
 * together; the Delivered SMS and email go out after that commit, once.
 */
@Injectable()
export class OutcomesService {
  private readonly log = new Logger('Outcomes');
  constructor(private readonly db: PrismaService, private readonly orders: OrdersService, private readonly audit: AuditService) {}

  private mine(partnerId: string): Prisma.OrderWhereInput {
    return { handoverItems: { some: { flagged: false, handover: { status: 'ACCEPTED', partnerId } } } };
  }

  /** Handed-over orders first (the ones still to report), `status=all` or a finished status for the rest; `q` finds an order number or a phone. */
  async list(partnerId: string, q: { q?: string; status?: string; page: number; perPage: number }) {
    const status = q.status === 'all' ? { in: ACTIVE } : ACTIVE.includes(q.status ?? '') ? q.status! : 'HANDED_OVER';
    const num = q.q ? this.orders.parseNumber(q.q) : -1;
    const where: Prisma.OrderWhereInput = { ...this.mine(partnerId), status: status as Prisma.OrderWhereInput['status'], ...(q.q ? { OR: [{ phone: { contains: q.q } }, ...(num > 0 ? [{ number: num }] : [])] } : {}) };
    const [total, rows] = await Promise.all([
      this.db.order.count({ where }),
      this.db.order.findMany({ where, include: deliveryInclude, orderBy: [{ outcomeAt: { sort: 'desc', nulls: 'first' } }, { number: 'asc' }], skip: (q.page - 1) * q.perPage, take: q.perPage }),
    ]);
    return { items: rows.map(dto), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) };
  }

  private async one(orderId: string) {
    return dto(await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: deliveryInclude }));
  }

  private async record(orderId: string, input: DeliveryOutcomeInput, actorId: string, ip?: string) {
    const s = await this.db.$transaction((tx) => this.orders.recordOutcomeIn(tx, orderId, input, actorId), { timeout: 30_000 });
    await this.orders.notifyOutcome(orderId, s.status).catch((e: Error) => this.log.warn(e.message));
    await this.audit.log(actorId, 'order.outcome', 'Order', orderId, undefined, { outcome: s.status, total: s.total, cashCollected: s.cashCollected, note: input.note }, ip);
    return this.one(orderId);
  }

  /** A Delivery man reports one of his own orders; anyone else's is a 404, never a 403, so its existence is not revealed. */
  async recordOwn(userId: string, orderId: string, input: DeliveryOutcomeInput, ip?: string) {
    const partner = await this.db.deliveryPartner.findUnique({ where: { employeeId: userId }, select: { id: true } });
    const own = partner && (await this.db.order.findFirst({ where: { id: orderId, ...this.mine(partner.id) }, select: { id: true } }));
    if (!own) throw new NotFoundException('Order not found');
    return this.record(orderId, input, userId, ip);
  }

  /** An Admin (delivery.update) reports any Handed-over order, for example when the Delivery man could not use the phone. */
  recordAny(orderId: string, input: DeliveryOutcomeInput, actorId: string, ip?: string) {
    return this.record(orderId, input, actorId, ip);
  }

  /** A Manager corrects an outcome already set; the note is required and goes to the Order log and the audit log. */
  async change(orderId: string, input: DeliveryOutcomeInput, note: string, actorId: string, ip?: string) {
    const before = await this.db.order.findUnique({ where: { id: orderId }, select: { status: true, outcomeTotal: true, cashCollected: true } });
    if (!before) throw new NotFoundException('Order not found');
    const s = await this.db.$transaction((tx) => this.orders.changeOutcomeIn(tx, orderId, input, actorId, note), { timeout: 30_000 });
    await this.orders.notifyOutcome(orderId, s.status).catch((e: Error) => this.log.warn(e.message));
    await this.audit.log(actorId, 'order.outcome.change', 'Order', orderId, { status: before.status, total: before.outcomeTotal?.toFixed(2), cashCollected: before.cashCollected?.toFixed(2) }, { outcome: s.status, total: s.total, cashCollected: s.cashCollected, note }, ip);
    return this.one(orderId);
  }
}
