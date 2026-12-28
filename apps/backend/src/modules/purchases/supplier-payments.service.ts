import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, toMinor, type MoneyPage, type OpenPayableDTO, type SupplierPaymentInput, type SupplierPaymentRowDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { momentOf, postAccountTx, reverseAccountTx } from '../accounts/post.js';
import { dhakaBetween, paged, slice, type ListFilter, type Paging } from '../reports/range.js';
import { dhakaDay, fieldError, purchaseNumber, PurchasesService } from './purchases.service.js';

/**
 * Money paid to a Supplier outside a Purchase, its receipt, its reversal, and the payable report. Every balance comes from
 * `PurchasesService.ledger`, so the Supplier page, the receipt and the report cannot disagree.
 */
@Injectable()
export class SupplierPaymentsService {
  constructor(private readonly db: PrismaService, private readonly purchases: PurchasesService) {}

  /** Posts one payment. More than the balance (an advance) is refused with the balance until the caller sends `confirmAdvance`. */
  async pay(supplierId: string, b: SupplierPaymentInput, actorId: string) {
    const amount = toMinor(b.amount);
    const today = dhakaDay(new Date());
    if (b.paidAt && b.paidAt > today) throw fieldError('paidAt', 'The payment date cannot be in the future');
    const id = await this.db.$transaction(async (tx) => {
      // The Supplier row is locked, so two payments entered together each see the other's effect on the balance.
      const found = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "Supplier" WHERE id = ${supplierId} FOR UPDATE`);
      if (!found.length) throw new NotFoundException();
      const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: supplierId } });
      if (supplier.isSystem) throw new ConflictException(`Nothing is owed to "${supplier.name}", so nothing can be paid`);
      const balance = toMinor((await this.purchases.ledger(supplier, tx)).balanceToPay);
      if (amount > balance && !b.confirmAdvance) {
        throw new ConflictException({
          message: balance > 0 ? 'This is more than the balance to pay, so the extra would be an advance to the Supplier. Confirm to record it.' : 'Nothing is owed to this Supplier, so this payment would be an advance. Confirm to record it.',
          balance: fromMinor(balance),
          requiresConfirmation: true,
        });
      }
      // A date picked from the calendar is stored at noon Bangladesh time, so it shows on that day wherever it is read.
      const paidAt = momentOf(b.paidAt);
      const p = await tx.supplierPayment.create({ data: { supplierId, amount: fromMinor(amount), method: b.method, reference: b.reference || null, note: b.note || null, paidAt, createdById: actorId } });
      const posted = await postAccountTx(tx, { accountId: b.accountId, method: b.method, direction: 'OUT', category: 'SUPPLIER_PAYMENT', amount, referenceType: 'supplier-payment', referenceId: p.id, referenceNumber: b.reference || null, note: `To ${supplier.name}`, occurredAt: paidAt, actorId });
      if (posted) await tx.supplierPayment.update({ where: { id: p.id }, data: { accountId: posted.accountId } });
      return p.id;
    });
    return this.receipt(id);
  }

  /** What the printed receipt shows: the row, who entered it, and the balance on the Supplier's ledger right after it. */
  async receipt(id: string) {
    const x = await this.db.supplierPayment.findUnique({ where: { id }, include: { supplier: true, account: { select: { id: true, name: true } }, createdBy: { select: { name: true } }, purchase: { select: { id: true, number: true } }, reversedBy: { select: { id: true, paidAt: true, note: true } } } });
    if (!x) throw new NotFoundException();
    const line = (await this.purchases.ledger(x.supplier)).lines.find((l) => l.paymentId === x.id)!;
    return {
      id: x.id,
      supplier: { id: x.supplier.id, name: x.supplier.name, phone: x.supplier.phone, address: x.supplier.address },
      amount: x.amount.toFixed(2), method: x.method, reference: x.reference, note: x.note, paidAt: x.paidAt, createdByName: x.createdBy?.name ?? null,
      purchase: x.purchase ? { id: x.purchase.id, purchaseNumber: purchaseNumber(x.purchase.number) } : null,
      reversalOfId: x.reversalOfId, reversedBy: x.reversedBy, account: x.account,
      balanceAfter: line.balance, isAdvance: toMinor(line.balance) < 0,
    };
  }

  /**
   * Cancels a payment with a second, negative row that points back at it: nothing is edited or deleted, a payment is reversed once,
   * and a reversal cannot itself be reversed. Reversing the payment made with a Purchase's approval puts its balance back.
   */
  async reverse(id: string, note: string, actorId: string) {
    const reversalId = await this.db.$transaction(async (tx) => {
      const found = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "SupplierPayment" WHERE id = ${id} FOR UPDATE`);
      if (!found.length) throw new NotFoundException();
      const x = await tx.supplierPayment.findUniqueOrThrow({ where: { id }, include: { reversedBy: { select: { id: true } } } });
      if (x.reversalOfId) throw new ConflictException('This row is a reversal already, so it cannot be reversed');
      if (x.reversedBy) throw new ConflictException('This payment has already been reversed');
      const r = await tx.supplierPayment.create({ data: { supplierId: x.supplierId, purchaseId: x.purchaseId, amount: fromMinor(-toMinor(x.amount)), method: x.method, accountId: x.accountId, reference: x.reference, note, createdById: actorId, reversalOfId: x.id } });
      await reverseAccountTx(tx, { referenceType: 'supplier-payment', referenceId: x.id, note: `Payment reversed: ${note}`, actorId });
      return r.id;
    });
    return this.receipt(reversalId);
  }

  /** Every payment and reversal, newest first; the total nets a payment against its reversal. */
  async list(f: ListFilter & { supplierId?: string }, p: Paging | null): Promise<MoneyPage<SupplierPaymentRowDTO>> {
    const n = /^(?:PU-)?(\d{1,9})$/i.exec(f.q ?? '')?.[1];
    const where: Prisma.SupplierPaymentWhereInput = {
      supplierId: f.supplierId, method: f.method, accountId: f.accountId, paidAt: dhakaBetween(f.from, f.to),
      OR: f.q ? [{ reference: { contains: f.q, mode: 'insensitive' } }, { note: { contains: f.q, mode: 'insensitive' } }, { supplier: { name: { contains: f.q, mode: 'insensitive' } } }, ...(n ? [{ purchase: { number: Number(n) } }] : [])] : undefined,
    };
    const [sum, rows] = await Promise.all([
      this.db.supplierPayment.aggregate({ where, _count: true, _sum: { amount: true } }),
      this.db.supplierPayment.findMany({ where, orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], ...slice(p), include: { supplier: { select: { id: true, name: true } }, account: { select: { id: true, name: true } }, createdBy: { select: { name: true } }, purchase: { select: { id: true, number: true } }, reversedBy: { select: { id: true } } } }),
    ]);
    const items = rows.map((x) => ({
      id: x.id, supplier: x.supplier, purchase: x.purchase && { id: x.purchase.id, purchaseNumber: purchaseNumber(x.purchase.number) }, amount: x.amount.toFixed(2), method: x.method, reference: x.reference, note: x.note, paidAt: x.paidAt.toISOString(),
      createdBy: x.createdBy?.name ?? null, account: x.account, reversalOfId: x.reversalOfId, reversed: !!x.reversedBy,
    }));
    return { ...paged(items, sum._count, p), totalAmount: sum._sum.amount?.toFixed(2) ?? '0.00' };
  }

  /**
   * What is still owed on which invoice, oldest first. A payment linked to a Purchase (`linked`, net of reversals) pays that Purchase first, up to its total.
   * The rest of `credit` (unlinked payments, returns, overpaid Purchases) pays the oldest remaining debt first (the opening balance counts from the day the
   * Supplier was added), so what is left always adds up to the balance. Worked out each time and stored nowhere.
   */
  private open(s: { opening: number; createdAt: Date; creditDays: number | null }, purchases: { id: string; number: number; invoiceNo: string | null; purchasedAt: Date; total: Prisma.Decimal }[], credit: number, linked: Map<string, number>): OpenPayableDTO[] {
    const today = Date.parse(dhakaDay(new Date()));
    const debts = [
      ...(s.opening > 0 ? [{ purchaseId: null, label: 'Opening balance', invoiceNo: null, date: dhakaDay(s.createdAt), total: s.opening }] : []),
      ...purchases.map((p) => ({ purchaseId: p.id, label: purchaseNumber(p.number), invoiceNo: p.invoiceNo, date: p.purchasedAt.toISOString().slice(0, 10), total: toMinor(p.total.toFixed(2)) })),
    ].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ ...d, direct: d.purchaseId ? Math.min(linked.get(d.purchaseId) ?? 0, d.total) : 0 }));
    let left = credit - debts.reduce((n, d) => n + d.direct, 0);
    return debts.flatMap(({ direct, ...d }) => {
      const extra = Math.min(left, d.total - direct); left -= extra;
      const used = direct + extra;
      const age = Math.round((today - Date.parse(d.date)) / 86_400_000);
      return used === d.total ? [] : [{ ...d, ageDays: age, total: fromMinor(d.total), remaining: fromMinor(d.total - used), dueInDays: s.creditDays === null ? null : s.creditDays - age }];
    });
  }

  /**
   * What Roopelle owes each Supplier: opening balance plus approved Purchases minus payments (reversals are negative payments) minus goods sent
   * back, one row per Supplier with a balance, so the total is the sum of the rows. A negative balance is an advance to that Supplier.
   */
  async payable() {
    const [suppliers, bought, paid, sentBack] = await Promise.all([
      this.db.supplier.findMany({ where: { isSystem: false }, select: { id: true, name: true, phone: true, isActive: true, openingBalance: true, creditDays: true, createdAt: true } }),
      this.db.purchase.groupBy({ by: ['supplierId'], where: { status: 'APPROVED' }, _sum: { total: true } }),
      this.db.supplierPayment.groupBy({ by: ['supplierId', 'purchaseId'], _sum: { amount: true } }),
      this.db.supplierReturn.groupBy({ by: ['supplierId'], _sum: { amount: true } }),
    ]);
    const purchased = new Map(bought.map((g) => [g.supplierId, g._sum.total ? toMinor(g._sum.total.toFixed(2)) : 0]));
    // `linked` is what was paid on each Purchase. A reversal keeps the `purchaseId` of the payment it cancels, so every sum is net of reversals.
    const payments = new Map<string, number>(); const linked = new Map<string, number>();
    for (const g of paid) {
      const amount = g._sum.amount ? toMinor(g._sum.amount.toFixed(2)) : 0;
      payments.set(g.supplierId, (payments.get(g.supplierId) ?? 0) + amount);
      if (g.purchaseId) linked.set(g.purchaseId, amount);
    }
    const returns = new Map(sentBack.map((g) => [g.supplierId, g._sum.amount ? toMinor(g._sum.amount.toFixed(2)) : 0]));
    const rows = suppliers
      .map((s) => {
        const opening = toMinor(s.openingBalance); const bou = purchased.get(s.id) ?? 0; const pay = payments.get(s.id) ?? 0; const ret = returns.get(s.id) ?? 0;
        return { id: s.id, name: s.name, phone: s.phone, isActive: s.isActive, creditDays: s.creditDays, createdAt: s.createdAt, opening, purchased: bou, paid: pay, returned: ret, balance: opening + bou - pay - ret };
      })
      .filter((r) => r.balance !== 0)
      .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
    const bills = await this.db.purchase.findMany({ where: { status: 'APPROVED', supplierId: { in: rows.filter((r) => r.balance > 0).map((r) => r.id) } }, orderBy: [{ purchasedAt: 'asc' }, { number: 'asc' }], select: { id: true, supplierId: true, number: true, invoiceNo: true, purchasedAt: true, total: true } });
    const unpaid = new Map(rows.map((r) => [r.id, r.balance > 0 ? this.open(r, bills.filter((b) => b.supplierId === r.id), r.paid + r.returned, linked) : []]));
    const overdueOf = (id: string) => unpaid.get(id)!.filter((o) => o.dueInDays !== null && o.dueInDays < 0).reduce((n, o) => n + toMinor(o.remaining), 0);
    const owed = rows.filter((r) => r.balance > 0).reduce((n, r) => n + r.balance, 0);
    const advance = rows.filter((r) => r.balance < 0).reduce((n, r) => n - r.balance, 0);
    return {
      rows: rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone, isActive: r.isActive, openingBalance: fromMinor(r.opening), totalPurchased: fromMinor(r.purchased), totalPaid: fromMinor(r.paid), totalReturned: fromMinor(r.returned), balance: fromMinor(r.balance), isAdvance: r.balance < 0, creditDays: r.creditDays, oldestDays: unpaid.get(r.id)![0]?.ageDays ?? null, overdue: fromMinor(overdueOf(r.id)), open: unpaid.get(r.id)! })),
      totals: { overdue: fromMinor(rows.reduce((n, r) => n + overdueOf(r.id), 0)), overdueSuppliers: rows.filter((r) => overdueOf(r.id) > 0).length, suppliers: rows.length, toPay: fromMinor(owed), advance: fromMinor(advance), balance: fromMinor(owed - advance) },
    };
  }
}
