import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type AdvanceDTO, type AdvanceInput, type MoneyPage, type OrderMoneyDTO, type RefundDTO, type RefundInput, type RefundPayInput } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { postAccountTx, reverseAccountTx } from '../accounts/post.js';
import { partnerOfOrder } from '../delivery/partner-ledger.js';
import { moneyFigures, verifiedAdvances, verifiedTotal } from './advances.js';
import { orderNumber } from './orders.service.js';
import { cashToCollect } from './packing.service.js';
import { dhakaBetween, orderNumberIn, paged, slice, type ListFilter, type Paging } from '../reports/range.js';

const fieldError = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const minor = (d: Prisma.Decimal) => toMinor(d.toFixed(2));
const OUTCOMES = ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'];

const advanceInclude = { createdBy: { select: { name: true } }, verifiedBy: { select: { name: true } }, rejectedBy: { select: { name: true } }, order: { select: { number: true } }, account: { select: { id: true, name: true } } } satisfies Prisma.AdvanceInclude;
type AdvanceRow = Prisma.AdvanceGetPayload<{ include: typeof advanceInclude }>;
const refundInclude = { createdBy: { select: { name: true } }, paidBy: { select: { name: true } }, cancelledBy: { select: { name: true } }, order: { select: { number: true } }, account: { select: { id: true, name: true } } } satisfies Prisma.RefundInclude;
type RefundRow = Prisma.RefundGetPayload<{ include: typeof refundInclude }>;
const pathaoCash = {
  consignment: { select: { collectedAmount: true } },
  pathaoPayoutLines: { select: { collected: true }, take: 1 },
} satisfies Prisma.OrderInclude;

export const advanceDto = (a: AdvanceRow): AdvanceDTO => ({
  id: a.id, orderId: a.orderId, orderNumber: orderNumber(a.order.number), method: a.method, transactionId: a.transactionId, amount: a.amount.toFixed(2), status: a.status,
  createdBy: a.createdBy?.name ?? null, createdAt: a.createdAt.toISOString(), verifiedBy: a.verifiedBy?.name ?? null, verifiedAt: a.verifiedAt?.toISOString() ?? null,
  rejectedBy: a.rejectedBy?.name ?? null, rejectedAt: a.rejectedAt?.toISOString() ?? null, rejectReason: a.rejectReason,
  senderPhone: a.senderPhone, proof: a.proofKey?.split('/').pop() ?? null, account: a.account,
});
const refundDto = (r: RefundRow): RefundDTO => ({
  id: r.id, orderId: r.orderId, orderNumber: orderNumber(r.order.number), amount: r.amount.toFixed(2), method: r.method, reference: r.reference, note: r.note, createdBy: r.createdBy?.name ?? null, createdAt: r.createdAt.toISOString(), status: r.status, account: r.account,
  paidBy: r.paidBy?.name ?? null, paidAt: r.paidAt?.toISOString() ?? null, cancelledBy: r.cancelledBy?.name ?? null, cancelledAt: r.cancelledAt?.toISOString() ?? null, cancelReason: r.cancelReason,
});

/**
 * Advances (money a Customer sent before delivery) and Refund records (money given back outside the system). The order row is locked for every write, so two
 * people verifying Advances, or an Advance and a Refund, on one order see each other. Only a VERIFIED Advance lowers the cash to collect (`cashToCollect`).
 * No payment gateway is ever called.
 */
@Injectable()
export class AdvancesService {
  constructor(private readonly db: PrismaService, private readonly storage: StorageService) {}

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

  async record(orderId: string, b: AdvanceInput, actorId: string, proof?: Buffer): Promise<AdvanceDTO> {
    const transactionId = b.transactionId.trim();
    const proofKey = proof ? (await this.storage.putImage(proof, 'advances')).storageKey : null;
    try {
      return await this.db.$transaction(async (tx) => {
        const o = await this.lock(tx, orderId);
        if (['CANCELLED', 'REJECTED'].includes(o.status)) throw new BadRequestException(`This order is ${o.status.toLowerCase()}, so it takes no Advance`);
        if (o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID') throw new BadRequestException('This order was paid online, so it takes no Advance');
        await this.room(tx, orderId, o.grandTotal, b.amount);
        const a = await tx.advance.create({ data: { orderId, method: b.method, transactionId, txKey: transactionId.toLowerCase(), amount: b.amount, senderPhone: b.senderPhone, proofKey, createdById: actorId }, include: advanceInclude });
        await tx.orderLog.create({ data: { orderId, actorId, field: 'advance', fromValue: null, toValue: 'PENDING', note: `${a.amount.toFixed(2)} by ${a.method} (${transactionId}) recorded` } });
        return advanceDto(a);
      });
    } catch (e) {
      if (proofKey) await this.storage.remove(proofKey).catch(() => undefined);
      if (!isUnique(e)) throw e;
      const used = await this.db.advance.findUnique({ where: { txKey: transactionId.toLowerCase() }, select: { order: { select: { number: true } } } });
      const message = `This transaction ID is already recorded${used ? ` on ${orderNumber(used.order.number)}` : ''}`;
      throw new ConflictException({ message, errors: [{ path: 'transactionId', message }] });
    }
  }

  /** Where a transaction ID is already recorded, so the form can say so before it is sent. The database refuses it anyway. */
  async taken(transactionId: string) {
    const a = await this.db.advance.findUnique({ where: { txKey: transactionId.trim().toLowerCase() }, select: { status: true, orderId: true, order: { select: { number: true } } } });
    return { taken: a ? { orderId: a.orderId, orderNumber: orderNumber(a.order.number), status: a.status } : null };
  }

  /** Screenshots are private to staff; /media does not serve this folder. */
  proof(file: string) { return this.storage.read(`public/advances/${file}`).catch(() => { throw new NotFoundException(); }); }

  verify(id: string, actorId: string, accountId?: string) { return this.settle(id, actorId, 'VERIFIED', undefined, accountId); }
  reject(id: string, reason: string, actorId: string) { return this.settle(id, actorId, 'REJECTED', reason); }

  /** Verifies one after the other, each on its own: one that cannot be verified says why and stops nothing. */
  async verifyMany(ids: string[], actorId: string, accountId?: string) {
    const verified: AdvanceDTO[] = []; const failed: { id: string; message: string }[] = [];
    for (const id of new Set(ids)) {
      try { verified.push(await this.verify(id, actorId, accountId)); } catch (e) {
        if (!(e instanceof HttpException)) throw e;
        failed.push({ id, message: e.message });
      }
    }
    return { verified, failed };
  }

  /** Accounts' decision. A Pending Advance can be verified or rejected; a verified one can still be rejected (a payment that never arrived). */
  private async settle(id: string, actorId: string, to: 'VERIFIED' | 'REJECTED', reason?: string, accountId?: string): Promise<AdvanceDTO> {
    const found = await this.db.advance.findUnique({ where: { id }, select: { orderId: true } });
    if (!found) throw new NotFoundException('Advance not found');
    return this.db.$transaction(async (tx) => {
      const o = await this.lock(tx, found.orderId);
      const was = await tx.advance.findUniqueOrThrow({ where: { id } });
      if (to === 'VERIFIED' ? was.status !== 'PENDING' : was.status === 'REJECTED') throw new ConflictException(`This Advance is already ${was.status.toLowerCase()}`);
      if (to === 'VERIFIED' && o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID') throw new BadRequestException('This order was paid online, so an Advance cannot be verified');
      if (to === 'VERIFIED') await this.room(tx, found.orderId, o.grandTotal, was.amount.toFixed(2), id);
      const now = new Date();
      const number = orderNumber(o.number);
      // Verified money lands in a wallet; taking the verification back takes it out again with a linked opposite row.
      const posted = to === 'VERIFIED' ? await postAccountTx(tx, { accountId, method: was.method, direction: 'IN', category: 'ADVANCE', amount: minor(was.amount), referenceType: 'advance', referenceId: id, referenceNumber: number, note: `Advance ${was.transactionId}`, occurredAt: now, actorId }) : null;
      if (was.status === 'VERIFIED') await reverseAccountTx(tx, { referenceType: 'advance', referenceId: id, note: `Advance ${was.transactionId} rejected: ${reason}`, actorId, occurredAt: now });
      const a = await tx.advance.update({ where: { id }, include: advanceInclude, data: to === 'VERIFIED' ? { status: to, verifiedById: actorId, verifiedAt: now, accountId: posted?.accountId ?? null } : { status: to, rejectedById: actorId, rejectedAt: now, rejectReason: reason } });
      if (was.status === 'VERIFIED') {
        const { paid, reservedMinor } = await this.figures(tx, found.orderId);
        if (paid < reservedMinor) throw new BadRequestException('Rejecting this Advance would leave less paid than the refunds already recorded');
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
        if (o.cashCollected !== null) {
          const nextCash = Math.max(0, minor(o.cashCollected) - over);
          await tx.order.update({ where: { id: orderId }, data: { cashCollected: fromMinor(nextCash) } });
          await tx.orderLog.create({ data: { orderId, actorId, field: 'cashCollected', fromValue: o.cashCollected.toFixed(2), toValue: fromMinor(nextCash), note: `${what}: partner ledger lowered by ${fromMinor(over)}` } });
        }
        effects.push(`Partner ledger lowered by ${fromMinor(over)}`);
      }
    }
    return effects;
  }

  /** Accounts' list: Advances waiting for a decision (or the other statuses), oldest first. */
  async list(status: 'PENDING' | 'VERIFIED' | 'REJECTED'): Promise<AdvanceDTO[]> {
    return (await this.db.advance.findMany({ where: { status }, include: advanceInclude, orderBy: { createdAt: 'asc' }, take: 200 })).map(advanceDto);
  }

  private advanceWhere(f: ListFilter & { status?: 'PENDING' | 'VERIFIED' | 'REJECTED' }): Prisma.AdvanceWhereInput {
    const n = orderNumberIn(f.q);
    return {
      status: f.status, method: f.method, accountId: f.accountId, createdAt: dhakaBetween(f.from, f.to),
      OR: f.q ? [{ transactionId: { contains: f.q, mode: 'insensitive' } }, { senderPhone: { contains: f.q } }, { order: { phone: { contains: f.q } } }, ...(n === null ? [] : [{ order: { number: n } }])] : undefined,
    };
  }

  /** The Advances register: Pending oldest first (the queue), anything else newest first. The All-tab total excludes REJECTED rows. */
  async search(f: ListFilter & { status?: 'PENDING' | 'VERIFIED' | 'REJECTED' }, p: Paging | null): Promise<MoneyPage<AdvanceDTO> & { counts: Record<string, number> }> {
    const where = this.advanceWhere(f); const dir = f.status === 'PENDING' ? 'asc' : 'desc';
    const sumWhere = f.status ? where : { ...where, status: { not: 'REJECTED' as const } };
    const [count, sum, rows, groups] = await Promise.all([
      this.db.advance.count({ where }),
      this.db.advance.aggregate({ where: sumWhere, _sum: { amount: true } }),
      this.db.advance.findMany({ where, include: advanceInclude, orderBy: [{ createdAt: dir }, { id: dir }], ...slice(p) }),
      this.db.advance.groupBy({ by: ['status'], where: this.advanceWhere({ ...f, status: undefined }), _count: { _all: true } }),
    ]);
    return { ...paged(rows.map(advanceDto), count, p), totalAmount: fromMinor(sum._sum.amount ? minor(sum._sum.amount) : 0), counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) };
  }

  private async figures(tx: Tx, orderId: string) {
    return moneyFigures(await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: {
      advances: { select: { amount: true, status: true } }, refunds: { select: { amount: true, status: true } }, ...pathaoCash,
    } }));
  }

  /** Refund record: money Accounts gave back outside the system, or still has to (PENDING). Both together cannot pass what was paid. */
  async refund(orderId: string, b: RefundInput, actorId: string): Promise<RefundDTO> {
    return this.db.$transaction(async (tx) => {
      const o = await this.lock(tx, orderId);
      const { refundable } = await this.figures(tx, orderId);
      if (toMinor(b.amount) > toMinor(refundable)) throw fieldError('amount', `A refund cannot be more than ${refundable}, what was paid less the refunds already recorded`);
      const paid = b.status === 'PAID'; const now = new Date();
      const r = await tx.refund.create({ data: { orderId, amount: b.amount, method: b.method, reference: b.reference || null, note: b.note || null, status: b.status, createdById: actorId, ...(paid ? { paidById: actorId, paidAt: now } : {}) } });
      const accountId = paid ? await this.payOut(tx, r, o.number, b.accountId, actorId, now) : null;
      const saved = accountId ? await tx.refund.update({ where: { id: r.id }, data: { accountId }, include: refundInclude }) : await tx.refund.findUniqueOrThrow({ where: { id: r.id }, include: refundInclude });
      await tx.orderLog.create({ data: { orderId, actorId, field: 'refund', fromValue: null, toValue: r.amount.toFixed(2), note: `${paid ? `Refund by ${r.method} (${r.reference})` : `Refund to pay by ${r.method}`}${r.note ? `: ${r.note}` : ''}` } });
      return refundDto(saved);
    });
  }

  private async payOut(tx: Tx, r: { id: string; amount: Prisma.Decimal; method: 'BKASH' | 'NAGAD' | 'BANK' | 'CASH'; reference: string | null }, number: number, accountId: string | undefined, actorId: string, at: Date) {
    const posted = await postAccountTx(tx, { accountId, method: r.method, direction: 'OUT', category: 'REFUND', amount: minor(r.amount), referenceType: 'refund', referenceId: r.id, referenceNumber: orderNumber(number), note: `Refund ${r.reference ?? ''}`.trim(), occurredAt: at, actorId });
    return posted?.accountId ?? null;
  }

  /** Locks the order (as every money write does) and reads the Refund behind that lock. */
  private async lockRefund(tx: Tx, id: string) {
    const found = await tx.refund.findUnique({ where: { id }, select: { orderId: true } });
    if (!found) throw new NotFoundException('Refund not found');
    const order = await this.lock(tx, found.orderId);
    return { order, refund: await tx.refund.findUniqueOrThrow({ where: { id } }) };
  }

  /** A pending Refund is paid: it leaves a wallet and from now on lowers the net sale. */
  async payRefund(id: string, b: RefundPayInput, actorId: string): Promise<RefundDTO> {
    return this.db.$transaction(async (tx) => {
      const { order, refund } = await this.lockRefund(tx, id);
      if (refund.status !== 'PENDING') throw new ConflictException(`This refund is already ${refund.status.toLowerCase()}`);
      const now = new Date();
      const accountId = await this.payOut(tx, { ...refund, method: b.method, reference: b.reference }, order.number, b.accountId, actorId, now);
      const r = await tx.refund.update({ where: { id }, include: refundInclude, data: { status: 'PAID', method: b.method, reference: b.reference, accountId, paidById: actorId, paidAt: now } });
      await tx.orderLog.create({ data: { orderId: r.orderId, actorId, field: 'refund', fromValue: 'PENDING', toValue: 'PAID', note: `Refund of ${r.amount.toFixed(2)} paid by ${r.method} (${r.reference})` } });
      return refundDto(r);
    });
  }

  /** Calls a pending Refund off, or takes back one recorded as paid by mistake: its wallet row gets a linked opposite one and the net sale goes back up. */
  async cancelRefund(id: string, reason: string, actorId: string): Promise<RefundDTO> {
    return this.db.$transaction(async (tx) => {
      const { refund } = await this.lockRefund(tx, id);
      if (refund.status === 'CANCELLED') throw new ConflictException('This refund is already cancelled');
      const now = new Date();
      await reverseAccountTx(tx, { referenceType: 'refund', referenceId: id, note: `Refund cancelled: ${reason}`, actorId, occurredAt: now });
      const r = await tx.refund.update({ where: { id }, include: refundInclude, data: { status: 'CANCELLED', cancelledById: actorId, cancelledAt: now, cancelReason: reason } });
      await tx.orderLog.create({ data: { orderId: r.orderId, actorId, field: 'refund', fromValue: refund.status, toValue: 'CANCELLED', note: `Refund of ${r.amount.toFixed(2)} cancelled: ${reason}` } });
      return refundDto(r);
    });
  }

  private refundWhere(f: ListFilter & { status?: 'PENDING' | 'PAID' | 'CANCELLED' }): Prisma.RefundWhereInput {
    const n = orderNumberIn(f.q);
    return {
      status: f.status, method: f.method, accountId: f.accountId, createdAt: dhakaBetween(f.from, f.to),
      OR: f.q ? [{ reference: { contains: f.q, mode: 'insensitive' } }, { note: { contains: f.q, mode: 'insensitive' } }, { order: { phone: { contains: f.q } } }, ...(n === null ? [] : [{ order: { number: n } }])] : undefined,
    };
  }

  /** The Refunds register, newest first. The All-tab total excludes CANCELLED rows. */
  async refunds(f: ListFilter & { status?: 'PENDING' | 'PAID' | 'CANCELLED' }, p: Paging | null): Promise<MoneyPage<RefundDTO> & { counts: Record<string, number> }> {
    const where = this.refundWhere(f);
    const sumWhere = f.status ? where : { ...where, status: { not: 'CANCELLED' as const } };
    const [count, sum, rows, groups] = await Promise.all([
      this.db.refund.count({ where }),
      this.db.refund.aggregate({ where: sumWhere, _sum: { amount: true } }),
      this.db.refund.findMany({ where, include: refundInclude, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...slice(p) }),
      this.db.refund.groupBy({ by: ['status'], where: this.refundWhere({ ...f, status: undefined }), _count: { _all: true } }),
    ]);
    return { ...paged(rows.map(refundDto), count, p), totalAmount: fromMinor(sum._sum.amount ? minor(sum._sum.amount) : 0), counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) };
  }

  /** The order page's money block: every Advance and Refund, the cash still to collect and the net sale. */
  async money(orderId: string): Promise<OrderMoneyDTO> {
    const o = await this.db.order.findUnique({ where: { id: orderId }, include: { advances: { include: advanceInclude, orderBy: { createdAt: 'asc' } }, refunds: { include: refundInclude, orderBy: { createdAt: 'asc' } }, ...pathaoCash } });
    if (!o) throw new NotFoundException('Order not found');
    const { verifiedAdvances: verified, refunded, refundable, netSale } = moneyFigures(o);
    return { advances: o.advances.map(advanceDto), refunds: o.refunds.map(refundDto), cashToCollect: cashToCollect({ ...o, advances: o.advances.filter((a) => a.status === 'VERIFIED') }), netSale, verifiedAdvances: verified, refunded, refundable };
  }
}
