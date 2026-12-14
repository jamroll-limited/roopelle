import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type CashReceiptDTO, type CashReceiptInput, type CashReceiptPartnerDTO, type DeliveryManLedgerDTO, type PartnerRefDTO, type ReceivableReportDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { orderNumber } from '../orders/orders.service.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { lockPartner, unpaidOrders, voucherNumber } from './partner-ledger.js';

const money = (d: Prisma.Decimal) => toMinor(d.toFixed(2));
/** Bangladesh calendar days from `from` to now. */
export const ageDays = (from: Date) => Math.round((Date.parse(dhakaDay(new Date())) - Date.parse(dhakaDay(from))) / 86_400_000);

/**
 * The Partner ledger as the office and the Delivery man read it, Cash receipts (a Payment with its voucher, allocation and reversal) and the receivable report.
 * The postings from outcomes and Missing goods are in `partner-ledger.ts`; every figure here is summed from the same entries, so the ledger, the voucher and the
 * report cannot disagree.
 */
@Injectable()
export class PartnerLedgerService {
  constructor(private readonly db: PrismaService) {}

  /** Every entry oldest first with the running balance after it. A Cash receipt line is `reversed` once a later reversal cancelled it. */
  async ledger(partner: PartnerRefDTO): Promise<DeliveryManLedgerDTO> {
    const entries = await this.db.partnerLedgerEntry.findMany({
      where: { partnerId: partner.id }, orderBy: { seq: 'asc' },
      include: { order: { select: { number: true } }, payment: { select: { number: true, reversedBy: { select: { id: true } }, reversalOf: { select: { number: true } } } } },
    });
    let running = 0;
    const lines = entries.map((e) => {
      running += money(e.amount);
      const voucher = e.payment ? e.payment.number ?? e.payment.reversalOf?.number ?? null : null;
      return {
        id: e.id, date: e.createdAt.toISOString(), kind: e.kind, note: e.note ?? '', amount: e.amount.toFixed(2), balance: fromMinor(running),
        orderId: e.orderId, orderNumber: e.order ? orderNumber(e.order.number) : null, paymentId: e.paymentId, voucherNumber: voucher === null ? null : voucherNumber(voucher),
        reversed: e.kind === 'PAYMENT' && !!e.payment?.reversedBy,
      };
    });
    return { partner, balance: fromMinor(running), lines };
  }

  /**
   * Takes cash from a Delivery partner: one numbered Payment, paid against his unpaid orders oldest first (the last one part-paid), whatever is left over
   * stays unallocated as his credit. The partner row is locked, so two receipts for him cannot allocate the same order twice.
   */
  async receive(partnerId: string, b: CashReceiptInput, actorId: string) {
    const amount = toMinor(b.amount);
    const id = await this.db.$transaction(async (tx) => {
      await lockPartner(tx, partnerId);
      // The counter row stays locked until this transaction ends: voucher numbers are gapless and a rollback gives its number back.
      const [{ value: number }] = await tx.$queryRaw<{ value: number }[]>(Prisma.sql`INSERT INTO "Counter" ("key", "value") VALUES ('cash-receipt', 1) ON CONFLICT ("key") DO UPDATE SET "value" = "Counter"."value" + 1 RETURNING "value"`);
      const p = await tx.partnerPayment.create({ data: { number, partnerId, amount: fromMinor(amount), note: b.note || null, createdById: actorId } });
      let left = amount;
      for (const o of await unpaidOrders(tx, partnerId)) {
        if (left <= 0) break;
        const take = Math.min(left, o.remaining);
        await tx.partnerPaymentAllocation.create({ data: { paymentId: p.id, orderId: o.orderId, amount: fromMinor(take) } });
        left -= take;
      }
      await tx.partnerLedgerEntry.create({ data: { partnerId, kind: 'PAYMENT', amount: fromMinor(-amount), paymentId: p.id, note: `Cash receipt ${voucherNumber(number)}${b.note ? `: ${b.note}` : ''}`, createdById: actorId } });
      return p.id;
    }, { timeout: 30_000 });
    return this.receipt(id);
  }

  /** What the voucher prints: the row, who entered it, the orders it paid, what stayed unallocated, and the balance on his ledger right after it. */
  async receipt(id: string): Promise<CashReceiptDTO> {
    const x = await this.db.partnerPayment.findUnique({
      where: { id },
      include: {
        partner: { select: { id: true, name: true, kind: true, phone: true } }, createdBy: { select: { name: true } },
        reversalOf: { select: { id: true, number: true } }, reversedBy: { select: { id: true, createdAt: true, note: true } },
        allocations: { orderBy: { createdAt: 'asc' }, include: { order: { select: { number: true } } } },
      },
    });
    if (!x) throw new NotFoundException();
    const entry = await this.db.partnerLedgerEntry.findFirstOrThrow({ where: { paymentId: id }, select: { seq: true } });
    const after = await this.db.partnerLedgerEntry.aggregate({ where: { partnerId: x.partnerId, seq: { lte: entry.seq } }, _sum: { amount: true } });
    const allocated = x.allocations.reduce((n, a) => n + money(a.amount), 0);
    return {
      id: x.id, voucherNumber: x.number === null ? null : voucherNumber(x.number), partner: x.partner, amount: x.amount.toFixed(2), note: x.note, createdAt: x.createdAt.toISOString(), createdByName: x.createdBy?.name ?? null,
      orders: x.allocations.map((a) => ({ orderId: a.orderId, orderNumber: orderNumber(a.order.number), amount: a.amount.toFixed(2) })),
      unallocated: fromMinor(money(x.amount) - allocated), balanceAfter: fromMinor(after._sum.amount ? money(after._sum.amount) : 0),
      reversalOfId: x.reversalOfId, reversalOfVoucher: x.reversalOf?.number ? voucherNumber(x.reversalOf.number) : null,
      reversedBy: x.reversedBy ? { id: x.reversedBy.id, createdAt: x.reversedBy.createdAt.toISOString(), note: x.reversedBy.note } : null,
    };
  }

  /**
   * Cancels a Cash receipt with a second, negative row that points back at it: its allocations are mirrored and one opposite entry is posted, so the balance and
   * every order go back exactly. Nothing is edited or deleted; a receipt is reversed once and a reversal cannot itself be reversed.
   */
  async reverse(id: string, note: string, actorId: string) {
    const reversalId = await this.db.$transaction(async (tx) => {
      const found = await tx.partnerPayment.findUnique({ where: { id }, select: { partnerId: true } });
      if (!found) throw new NotFoundException();
      await lockPartner(tx, found.partnerId);
      const x = await tx.partnerPayment.findUniqueOrThrow({ where: { id }, include: { reversedBy: { select: { id: true } }, allocations: true } });
      if (x.reversalOfId) throw new ConflictException('This row is a reversal already, so it cannot be reversed');
      if (x.reversedBy) throw new ConflictException('This cash receipt has already been reversed');
      const r = await tx.partnerPayment.create({ data: { partnerId: x.partnerId, amount: fromMinor(-money(x.amount)), note, reversalOfId: x.id, createdById: actorId } });
      for (const a of x.allocations) await tx.partnerPaymentAllocation.create({ data: { paymentId: r.id, orderId: a.orderId, amount: fromMinor(-money(a.amount)) } });
      await tx.partnerLedgerEntry.create({ data: { partnerId: x.partnerId, kind: 'REVERSAL', amount: x.amount, paymentId: r.id, note: `Cash receipt ${voucherNumber(x.number!)} reversed: ${note}`, createdById: actorId } });
      return r.id;
    }, { timeout: 30_000 });
    return this.receipt(reversalId);
  }

  /** The counter's picker: every active Delivery partner, and any other partner who still holds money, with his balance and how many unpaid orders it covers. */
  async partners(): Promise<CashReceiptPartnerDTO[]> {
    const [partners, balances, unpaid] = await Promise.all([
      this.db.deliveryPartner.findMany({ select: { id: true, name: true, kind: true, phone: true, isActive: true } }),
      this.db.partnerLedgerEntry.groupBy({ by: ['partnerId'], _sum: { amount: true } }),
      unpaidOrders(this.db),
    ]);
    const balance = new Map(balances.map((b) => [b.partnerId, b._sum.amount ? money(b._sum.amount) : 0]));
    return partners
      .filter((p) => p.isActive || (balance.get(p.id) ?? 0) !== 0)
      .map((p) => ({ id: p.id, name: p.name, kind: p.kind, phone: p.phone, balance: fromMinor(balance.get(p.id) ?? 0), unpaidOrders: unpaid.filter((o) => o.partnerId === p.id).length }))
      .sort((a, b) => toMinor(b.balance) - toMinor(a.balance) || a.name.localeCompare(b.name));
  }

  /**
   * What each Delivery partner still holds: his unpaid orders oldest first. `owed` is the sum of those orders, `credit` is whatever he has paid ahead (cash with
   * no order to pay yet, or an order Manager-corrected below what he already paid), and `balance = owed - credit` is exactly his ledger balance. Partners at
   * zero are left out, so the totals are the sum of the rows.
   */
  async receivable(): Promise<ReceivableReportDTO> {
    const [partners, balances, unpaid] = await Promise.all([
      this.db.deliveryPartner.findMany({ select: { id: true, name: true, kind: true, phone: true } }),
      this.db.partnerLedgerEntry.groupBy({ by: ['partnerId'], _sum: { amount: true } }),
      unpaidOrders(this.db),
    ]);
    const balance = new Map(balances.map((b) => [b.partnerId, b._sum.amount ? money(b._sum.amount) : 0]));
    const rows = partners.map((p) => {
      const orders = unpaid.filter((o) => o.partnerId === p.id);
      const owed = orders.reduce((n, o) => n + o.remaining, 0);
      const bal = balance.get(p.id) ?? 0;
      return { p, orders, owed, bal, credit: owed - bal };
    }).filter((r) => r.owed !== 0 || r.bal !== 0).sort((a, b) => b.bal - a.bal || a.p.name.localeCompare(b.p.name));
    const sum = (f: (r: (typeof rows)[number]) => number) => fromMinor(rows.reduce((n, r) => n + f(r), 0));
    return {
      rows: rows.map((r) => ({
        id: r.p.id, name: r.p.name, kind: r.p.kind, phone: r.p.phone, owed: fromMinor(r.owed), credit: fromMinor(r.credit), balance: fromMinor(r.bal), oldestDays: r.orders[0] ? ageDays(r.orders[0].at) : 0,
        orders: r.orders.map((o) => ({ orderId: o.orderId, orderNumber: orderNumber(o.number), outcomeAt: o.at.toISOString(), ageDays: ageDays(o.at), charged: fromMinor(o.owed), paid: fromMinor(o.paid), remaining: fromMinor(o.remaining) })),
      })),
      totals: { partners: rows.length, orders: rows.reduce((n, r) => n + r.orders.length, 0), owed: sum((r) => r.owed), credit: sum((r) => r.credit), balance: sum((r) => r.bal) },
    };
  }
}
