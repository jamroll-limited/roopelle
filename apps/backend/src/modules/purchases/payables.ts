import { fromMinor, toMinor, type OpenPayableDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { dhakaDay, purchaseNumber } from './purchases.service.js';

/**
 * What is still owed on which invoice, oldest first. A payment linked to a Purchase (`linked`, net of reversals) pays that Purchase first, up to its total.
 * The rest of `credit` (unlinked payments, returns, overpaid Purchases) pays the oldest remaining debt first (the opening balance counts from the day the
 * Supplier was added), so what is left always adds up to the balance. Worked out each time and stored nowhere.
 */
function open(s: { opening: number; createdAt: Date; creditDays: number | null }, purchases: { id: string; number: number; invoiceNo: string | null; purchasedAt: Date; total: Prisma.Decimal }[], credit: number, linked: Map<string, number>): OpenPayableDTO[] {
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
 * What Roopelle owes each Supplier, or only `supplierId`: opening balance plus approved Purchases minus payments (reversals are negative payments) minus goods
 * sent back, one row per Supplier with a balance, with its open debts. A negative balance is an advance to that Supplier. Amounts are in minor units.
 */
export async function payables(db: Prisma.TransactionClient, supplierId?: string) {
  const [suppliers, bought, paid, sentBack] = await Promise.all([
    db.supplier.findMany({ where: { id: supplierId, isSystem: false }, select: { id: true, name: true, phone: true, isActive: true, openingBalance: true, creditDays: true, createdAt: true } }),
    db.purchase.groupBy({ by: ['supplierId'], where: { supplierId, status: 'APPROVED' }, _sum: { total: true } }),
    db.supplierPayment.groupBy({ by: ['supplierId', 'purchaseId'], where: { supplierId }, _sum: { amount: true } }),
    db.supplierReturn.groupBy({ by: ['supplierId'], where: { supplierId }, _sum: { amount: true } }),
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
  const bills = await db.purchase.findMany({ where: { status: 'APPROVED', supplierId: { in: rows.filter((r) => r.balance > 0).map((r) => r.id) } }, orderBy: [{ purchasedAt: 'asc' }, { number: 'asc' }], select: { id: true, supplierId: true, number: true, invoiceNo: true, purchasedAt: true, total: true } });
  return rows.map((r) => ({ ...r, open: r.balance > 0 ? open(r, bills.filter((b) => b.supplierId === r.id), r.paid + r.returned, linked) : [] }));
}

/** What is left to pay on each approved Purchase that is not fully paid, in minor units; one that is missing owes nothing. */
export async function unpaidPurchases(db: Prisma.TransactionClient, supplierId?: string) {
  return new Map((await payables(db, supplierId)).flatMap((r) => r.open.flatMap((o) => (o.purchaseId ? [[o.purchaseId, toMinor(o.remaining)] as const] : []))));
}
