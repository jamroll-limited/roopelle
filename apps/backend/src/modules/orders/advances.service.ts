import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type AdvanceDTO, type AdvanceInput, type OrderMoneyDTO, type RefundDTO, type RefundInput } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { partnerOfOrder } from '../delivery/partner-ledger.js';
import { moneyFigures, verifiedAdvances, verifiedTotal } from './advances.js';
import { orderNumber } from './orders.service.js';
import { cashToCollect } from './packing.service.js';

const fieldError = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const minor = (d: Prisma.Decimal) => toMinor(d.toFixed(2));
const OUTCOMES = ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'];

const advanceInclude = { createdBy: { select: { name: true } }, verifiedBy: { select: { name: true } }, rejectedBy: { select: { name: true } }, order: { select: { number: true } } } satisfies Prisma.AdvanceInclude;
type AdvanceRow = Prisma.AdvanceGetPayload<{ include: typeof advanceInclude }>;
const refundInclude = { createdBy: { select: { name: true } } } satisfies Prisma.RefundInclude;
type RefundRow = Prisma.RefundGetPayload<{ include: typeof refundInclude }>;
const pathaoCash = {
  consignment: { select: { collectedAmount: true } },
  pathaoPayoutLines: { select: { collected: true }, take: 1 },
} satisfies Prisma.OrderInclude;

export const advanceDto = (a: AdvanceRow): AdvanceDTO => ({
  id: a.id, orderId: a.orderId, orderNumber: orderNumber(a.order.number), method: a.method, transactionId: a.transactionId, amount: a.amount.toFixed(2), status: a.status,
  createdBy: a.createdBy?.name ?? null, createdAt: a.createdAt.toISOString(), verifiedBy: a.verifiedBy?.name ?? null, verifiedAt: a.verifiedAt?.toISOString() ?? null,
  rejectedBy: a.rejectedBy?.name ?? null, rejectedAt: a.rejectedAt?.toISOString() ?? null, rejectReason: a.rejectReason,
});
const refundDto = (r: RefundRow): RefundDTO => ({ id: r.id, orderId: r.orderId, amount: r.amount.toFixed(2), method: r.method, reference: r.reference, note: r.note, createdBy: r.createdBy?.name ?? null, createdAt: r.createdAt.toISOString() });

/**
 * Advances (money a Customer sent before delivery) and Refund records (money given back outside the system). The order row is locked for every write, so two
 * people verifying Advances, or an Advance and a Refund, on one order see each other. Only a VERIFIED Advance lowers the cash to collect (`cashToCollect`).
 * No payment gateway is ever called.
 */
@Injectable()
export class AdvancesService {
  constructor(private readonly db: PrismaService) {}

  private async lock(tx: Tx, orderId: string) {
    const found = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`);
    if (!found.length) throw new NotFoundException('Order not found');
    return tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { number: true, status: true, paymentStatus: true, paymentMethod: true, grandTotal: true } });
  }

  /** The Advance plus the other VERIFIED ones must not pass the order total. */
  private async room(tx: Tx, orderId: string, grand: Prisma.Decimal, amount: string, except?: string) {
    const others = await tx.advance.aggregate({ where: { orderId, status: 'VERIFIED', ...(except ? { id: { not: except } } : {}) }, _sum: { amount: true } });
    const left = minor(grand) - (others._sum.amount ? minor(others._sum.amount) : 0);
    if (toMinor(amount) > left) throw fieldError('amount', `An Advance cannot be more than ${fromMinor(Math.max(0, left))}, the order total less the verified Advances`);
  }

  async record(orderId: string, b: AdvanceInput, actorId: string): Promise<AdvanceDTO> {
    const transactionId = b.transactionId.trim();
    try {
      return await this.db.$transaction(async (tx) => {
        const o = await this.lock(tx, orderId);
        if (['CANCELLED', 'REJECTED'].includes(o.status)) throw new BadRequestException(`This order is ${o.status.toLowerCase()}, so it takes no Advance`);
        if (o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID') throw new BadRequestException('This order was paid online, so it takes no Advance');
        await this.room(tx, orderId, o.grandTotal, b.amount);
        const a = await tx.advance.create({ data: { orderId, method: b.method, transactionId, txKey: transactionId.toLowerCase(), amount: b.amount, createdById: actorId }, include: advanceInclude });
        await tx.orderLog.create({ data: { orderId, actorId, field: 'advance', fromValue: null, toValue: 'PENDING', note: `${a.amount.toFixed(2)} by ${a.method} (${transactionId}) recorded` } });
        return advanceDto(a);
      });
    } catch (e) {
      if (!isUnique(e)) throw e;
      const used = await this.db.advance.findUnique({ where: { txKey: transactionId.toLowerCase() }, select: { order: { select: { number: true } } } });
      const message = `This transaction ID is already recorded${used ? ` on ${orderNumber(used.order.number)}` : ''}`;
      throw new ConflictException({ message, errors: [{ path: 'transactionId', message }] });
    }
  }

  verify(id: string, actorId: string) { return this.settle(id, actorId, 'VERIFIED'); }
  reject(id: string, reason: string, actorId: string) { return this.settle(id, actorId, 'REJECTED', reason); }

  /** Accounts' decision. A Pending Advance can be verified or rejected; a verified one can still be rejected (a payment that never arrived). */
  private async settle(id: string, actorId: string, to: 'VERIFIED' | 'REJECTED', reason?: string): Promise<AdvanceDTO> {
    const found = await this.db.advance.findUnique({ where: { id }, select: { orderId: true } });
    if (!found) throw new NotFoundException('Advance not found');
    return this.db.$transaction(async (tx) => {
      const o = await this.lock(tx, found.orderId);
      const was = await tx.advance.findUniqueOrThrow({ where: { id } });
      if (to === 'VERIFIED' ? was.status !== 'PENDING' : was.status === 'REJECTED') throw new ConflictException(`This Advance is already ${was.status.toLowerCase()}`);
      if (to === 'VERIFIED') await this.room(tx, found.orderId, o.grandTotal, was.amount.toFixed(2), id);
      const now = new Date();
      const a = await tx.advance.update({ where: { id }, include: advanceInclude, data: to === 'VERIFIED' ? { status: to, verifiedById: actorId, verifiedAt: now } : { status: to, rejectedById: actorId, rejectedAt: now, rejectReason: reason } });
      if (was.status === 'VERIFIED') {
        const { paid, refundedMinor } = await this.figures(tx, found.orderId);
        if (paid < refundedMinor) throw new BadRequestException('Rejecting this Advance would leave less paid than the refunds already recorded');
      }
      const effects = await this.afterHandover(tx, found.orderId, actorId, `Advance ${a.transactionId} ${to === 'VERIFIED' ? 'verified' : 'rejected'}`);
      const text = `${a.amount.toFixed(2)} by ${a.method} (${a.transactionId}) ${to === 'VERIFIED' ? 'verified' : `rejected: ${reason}`}`;
      await tx.orderLog.create({ data: { orderId: found.orderId, actorId, field: 'advance', fromValue: was.status, toValue: to, note: [text, ...effects].join('. ') } });
      return advanceDto(a);
    });
  }

  /**
   * An Advance verified or rejected after the parcel left the shop changes what the Customer owes at the door, but money already asked or posted is not
   * rewritten silently. Pathao: the amount we asked it to collect stays; the Consignment is flagged for staff, with both figures. Partner ledger: once the
   * Delivery man has reported an outcome, cash he is charged beyond what is now due is cancelled by one REVERSAL entry in this transaction; cash he did not
   * collect is never charged to him, so a rejection only shows in the Order log. Before an outcome the Delivery man's page and the ledger posting
   * already use the new figure. Returns what it did, for the Order log.
   */
  private async afterHandover(tx: Tx, orderId: string, actorId: string, what: string): Promise<string[]> {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { advances: verifiedAdvances, consignment: true } });
    const done = OUTCOMES.includes(o.status);
    const booked = o.consignment?.state === 'BOOKED' ? o.consignment : null;
    if (!done && !booked && o.status !== 'HANDED_OVER') return [];
    const due = o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID' ? 0 : Math.max(0, minor(o.outcomeTotal ?? o.grandTotal) - verifiedTotal(o.advances));
    const effects: string[] = [];
    if (booked && minor(booked.amountToCollect) !== due) {
      await tx.consignment.update({ where: { orderId }, data: { needsStaffCheck: true, staffCheckNote: `${what} after booking: Pathao was asked to collect ${booked.amountToCollect.toFixed(2)}, now ${fromMinor(due)}. Fix it in the Pathao panel, then clear this check` } });
      effects.push(`Pathao was asked to collect ${booked.amountToCollect.toFixed(2)}, now ${fromMinor(due)}: flagged for staff`);
    }
    const partnerId = done ? await partnerOfOrder(tx, orderId) : null;
    if (partnerId) {
      const held = await tx.partnerLedgerEntry.aggregate({ where: { orderId, partnerId, kind: { in: ['CASH_COLLECTED', 'REVERSAL'] } }, _sum: { amount: true } });
      const over = (held._sum.amount ? minor(held._sum.amount) : 0) - due;
      if (over > 0) {
        await tx.partnerLedgerEntry.create({ data: { partnerId, orderId, kind: 'REVERSAL', amount: fromMinor(-over), note: `${what} on ${orderNumber(o.number)}: ${fromMinor(due)} was due`, createdById: actorId } });
        effects.push(`Partner ledger lowered by ${fromMinor(over)}`);
      }
    }
    return effects;
  }

  /** Accounts' list: Advances waiting for a decision (or the other statuses), oldest first. */
  async list(status: 'PENDING' | 'VERIFIED' | 'REJECTED'): Promise<AdvanceDTO[]> {
    return (await this.db.advance.findMany({ where: { status }, include: advanceInclude, orderBy: { createdAt: 'asc' }, take: 200 })).map(advanceDto);
  }

  private async figures(tx: Tx, orderId: string) {
    return moneyFigures(await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: {
      advances: { select: { amount: true, status: true } }, refunds: { select: { amount: true } }, ...pathaoCash,
    } }));
  }

  /** Refund record: money Accounts gave back outside the system. The total given back cannot pass what was paid. */
  async refund(orderId: string, b: RefundInput, actorId: string): Promise<RefundDTO> {
    return this.db.$transaction(async (tx) => {
      await this.lock(tx, orderId);
      const { refundable } = await this.figures(tx, orderId);
      if (toMinor(b.amount) > toMinor(refundable)) throw fieldError('amount', `A refund cannot be more than ${refundable}, what was paid less the refunds already recorded`);
      const r = await tx.refund.create({ data: { orderId, amount: b.amount, method: b.method, reference: b.reference, note: b.note || null, createdById: actorId }, include: refundInclude });
      await tx.orderLog.create({ data: { orderId, actorId, field: 'refund', fromValue: null, toValue: r.amount.toFixed(2), note: `Refund by ${r.method} (${r.reference})${r.note ? `: ${r.note}` : ''}` } });
      return refundDto(r);
    });
  }

  /** The order page's money block: every Advance and Refund, the cash still to collect and the net sale. */
  async money(orderId: string): Promise<OrderMoneyDTO> {
    const o = await this.db.order.findUnique({ where: { id: orderId }, include: { advances: { include: advanceInclude, orderBy: { createdAt: 'asc' } }, refunds: { include: refundInclude, orderBy: { createdAt: 'asc' } }, ...pathaoCash } });
    if (!o) throw new NotFoundException('Order not found');
    const { verifiedAdvances: verified, refunded, refundable, netSale } = moneyFigures(o);
    return { advances: o.advances.map(advanceDto), refunds: o.refunds.map(refundDto), cashToCollect: cashToCollect({ ...o, advances: o.advances.filter((a) => a.status === 'VERIFIED') }), netSale, verifiedAdvances: verified, refunded, refundable };
  }
}
