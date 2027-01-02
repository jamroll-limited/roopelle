import { Injectable } from '@nestjs/common';
import { fromMinor, PERMISSIONS as P, toMinor, type AccountCategory, type AccountsOverviewDTO, type CashFlowDTO } from '@roopelle/shared';
import { PrismaService } from '../../infra/prisma.service.js';
import { PartnerLedgerService } from '../delivery/partner-ledger.service.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { NetProfitService } from '../expenses/net-profit.service.js';
import { PathaoPayoutService } from '../pathao/pathao-payout.service.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { SupplierPaymentsService } from '../purchases/supplier-payments.service.js';
import { AccountsService } from './accounts.service.js';
import { minorOf } from './post.js';
import { UnplacedService } from './unplaced.service.js';

/** The Accounts landing page. Each part comes from the service behind its own screen, so the figures agree, and only the parts the Role may see are read. */
@Injectable()
export class AccountsOverviewService {
  constructor(
    private readonly db: PrismaService, private readonly accounts: AccountsService, private readonly partners: PartnerLedgerService, private readonly payouts: PathaoPayoutService,
    private readonly suppliers: SupplierPaymentsService, private readonly expenses: ExpensesService, private readonly profit: NetProfitService, private readonly unplaced: UnplacedService,
  ) {}

  async overview(perms: readonly string[]): Promise<AccountsOverviewDTO> {
    const has = (p: string) => perms.includes(p); const day = dhakaDay(new Date()); const from = `${day.slice(0, 8)}01`;
    const ledger = has(P.LEDGER_VIEW); const spend = has(P.REPORT_VIEW) || has(P.EXPENSE_MANAGE); const report = has(P.REPORT_VIEW);
    const monthDay = new Date(`${from}T00:00:00Z`);
    const [wallets, receivable, unpaid, payable, advances, refunds, expenses, budget, unplaced, profit, issues, receipt, payments, recurring, waiting, closedNow, closedLast] = await Promise.all([
      this.accounts.wallets(), ledger ? this.partners.receivable() : null, ledger ? this.payouts.unpaid(0) : null, ledger ? this.suppliers.payable() : null,
      this.db.advance.aggregate({ where: { status: 'PENDING' }, _count: true, _sum: { amount: true } }), this.db.refund.aggregate({ where: { status: 'PENDING' }, _count: true, _sum: { amount: true } }),
      spend ? this.expenses.report(from, day) : null, spend ? this.expenses.budgets(day.slice(0, 7)) : null, this.unplaced.count(), report ? this.profit.figures(from, day) : null,
      ledger ? this.db.pathaoPayoutIssue.count({ where: { resolvedAt: null } }) : 0,
      ledger ? this.db.partnerPayment.findFirst({ where: { reversalOfId: null, reversedBy: null }, orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }], select: { id: true, amount: true, receivedAt: true, partner: { select: { name: true } } } }) : null,
      ledger ? this.suppliers.list({}, { page: 1, perPage: 20 }) : null,
      spend ? this.db.recurringExpense.count({ where: { isActive: true } }) : 0,
      spend ? this.db.expense.aggregate({ where: { status: 'PENDING_APPROVAL', deletedAt: null }, _count: true, _sum: { amount: true } }) : null,
      this.db.dailyCashClosing.count({ where: { reopenedAt: null, day: { gte: monthDay } } }), this.db.dailyCashClosing.aggregate({ where: { reopenedAt: null }, _max: { day: true } }),
    ]);
    const owed = (payable?.rows ?? []).filter((r) => !r.isAdvance).sort((a, b) => toMinor(b.balance) - toMinor(a.balance)); const paid = payments?.items.find((x) => !x.reversalOfId && !x.reversed);
    const neg = (v: string) => fromMinor(-toMinor(v));
    const active = wallets.filter((w) => w.isActive);
    const partners = receivable ? toMinor(receivable.totals.balance) : 0;
    const known = (unpaid ?? []).filter((x) => x.expected !== null); const pathao = known.reduce((n, x) => n + toMinor(x.expected!), 0);
    return {
      day, monthFrom: from, wallets: active, walletTotal: fromMinor(active.reduce((n, w) => n + toMinor(w.balance), 0)),
      ...(receivable && unpaid ? { receivables: { partners: fromMinor(partners), pathao: fromMinor(pathao), pathaoOrders: unpaid.length, pathaoUnknown: unpaid.length - known.length, total: fromMinor(partners + pathao),
        credit: receivable.totals.credit, aging: receivable.aging, overduePartners: receivable.overduePartners, payoutIssues: issues,
        lastReceipt: receipt && { id: receipt.id, amount: receipt.amount.toFixed(2), partner: receipt.partner.name, at: receipt.receivedAt.toISOString() } } } : {}),
      ...(payable && payments ? { payables: {
        toPay: payable.totals.toPay, advance: payable.totals.advance, suppliers: owed.length, overdue: payable.totals.overdue, oldestDays: owed.reduce<number | null>((n, r) => (r.oldestDays === null ? n : Math.max(n ?? 0, r.oldestDays)), null),
        top: owed.slice(0, 3).map((r) => { const billed = toMinor(r.openingBalance) + toMinor(r.totalPurchased); return { id: r.id, name: r.name, invoices: r.open.length, billed: fromMinor(billed), settled: fromMinor(billed - toMinor(r.balance)), balance: r.balance }; }),
        lastPayment: paid ? { id: paid.id, amount: paid.amount, supplier: paid.supplier.name, at: paid.paidAt } : null, payments: payments.total, totalPaid: payments.totalAmount,
      } } : {}),
      pendingAdvances: { count: advances._count, amount: fromMinor(minorOf(advances._sum.amount)) },
      pendingRefunds: { count: refunds._count, amount: fromMinor(minorOf(refunds._sum.amount)) },
      ...(expenses && budget ? { expenses: { spent: expenses.totals.total, budget: budget.totals.limit === '0.00' ? null : budget.totals.limit, overBudget: budget.rows.filter((r) => r.level === 'over').map((r) => r.category),
        count: expenses.totals.count, byCategory: expenses.rows.map((r) => ({ category: r.category, total: r.total })), recurring, waiting: { count: waiting?._count ?? 0, amount: fromMinor(minorOf(waiting?._sum.amount ?? null)) } } } : {}),
      unplaced,
      ...(profit ? { profit: { netSale: profit.netSale, netProfit: profit.netProfit, margin: profit.netMargin, cogs: profit.cogs, grossProfit: profit.grossProfit,
        fees: neg(fromMinor([profit.courierDelivery, profit.courierCod, profit.gatewayFees, profit.transferFees].reduce((n, x) => n + toMinor(x), 0))), expenses: neg(profit.expenses), stockLoss: neg(profit.adjustmentLoss) } } : {}),
      closings: { month: closedNow, last: closedLast._max.day?.toISOString().slice(0, 10) ?? null },
    };
  }

  /** The current month through all wallets or one, from the same lines as the Cashbook, so both show one balance. */
  async cashFlow(accountId?: string): Promise<CashFlowDTO> {
    const to = dhakaDay(new Date()); const from = `${to.slice(0, 8)}01`; const book = await this.accounts.cashbook({ accountId, from, to }, null);
    const days = Array.from({ length: Number(to.slice(8)) }, (_, i) => ({ day: `${from.slice(0, 8)}${String(i + 1).padStart(2, '0')}`, in: 0, out: 0, last: null as number | null }));
    const by = new Map<AccountCategory, { in: number; out: number }>();
    for (const l of book.items) {
      const d = days[Number(dhakaDay(new Date(l.occurredAt)).slice(8)) - 1]!; d.last = toMinor(l.balance);
      if (l.kind !== 'ENTRY') continue;
      const way = l.direction === 'IN' ? 'in' : 'out'; d[way] += toMinor(l.amount);
      if (l.category) { const c = by.get(l.category) ?? { in: 0, out: 0 }; c[way] += toMinor(l.amount); by.set(l.category, c); }
    }
    let balance = toMinor(book.opening);
    return {
      from, to, opening: book.opening, opened: book.opened, moneyIn: book.moneyIn, moneyOut: book.moneyOut, closing: book.closing,
      days: days.map((d) => { balance = d.last ?? balance; return { day: d.day, moneyIn: fromMinor(d.in), moneyOut: fromMinor(d.out), balance: fromMinor(balance) }; }),
      categories: [...by].sort(([, a], [, b]) => b.in + b.out - a.in - a.out).map(([category, c]) => ({ category, moneyIn: fromMinor(c.in), moneyOut: fromMinor(c.out) })),
      latest: book.items.filter((l) => l.kind === 'ENTRY').slice(-4).reverse(),
    };
  }
}
