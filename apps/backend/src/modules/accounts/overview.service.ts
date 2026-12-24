import { Injectable } from '@nestjs/common';
import { fromMinor, PERMISSIONS as P, toMinor, type AccountsOverviewDTO } from '@roopelle/shared';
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
    const [wallets, receivable, unpaid, payable, advances, refunds, expenses, budget, unplaced, profit] = await Promise.all([
      this.accounts.wallets(), ledger ? this.partners.receivable() : null, ledger ? this.payouts.unpaid(0) : null, ledger ? this.suppliers.payable() : null,
      this.db.advance.aggregate({ where: { status: 'PENDING' }, _count: true, _sum: { amount: true } }), this.db.refund.aggregate({ where: { status: 'PENDING' }, _count: true, _sum: { amount: true } }),
      spend ? this.expenses.report(from, day) : null, spend ? this.expenses.budgets(day.slice(0, 7)) : null, this.unplaced.count(), report ? this.profit.figures(from, day) : null,
    ]);
    const active = wallets.filter((w) => w.isActive);
    const partners = receivable ? toMinor(receivable.totals.balance) : 0;
    const known = (unpaid ?? []).filter((x) => x.expected !== null); const pathao = known.reduce((n, x) => n + toMinor(x.expected!), 0);
    return {
      day, monthFrom: from, wallets: active, walletTotal: fromMinor(active.reduce((n, w) => n + toMinor(w.balance), 0)),
      ...(receivable && unpaid ? { receivables: { partners: fromMinor(partners), pathao: fromMinor(pathao), pathaoOrders: unpaid.length, pathaoUnknown: unpaid.length - known.length, total: fromMinor(partners + pathao) } } : {}),
      ...(payable ? { payables: { toPay: payable.totals.toPay, advance: payable.totals.advance, suppliers: payable.rows.filter((r) => !r.isAdvance).length } } : {}),
      pendingAdvances: { count: advances._count, amount: fromMinor(minorOf(advances._sum.amount)) },
      pendingRefunds: { count: refunds._count, amount: fromMinor(minorOf(refunds._sum.amount)) },
      ...(expenses && budget ? { expenses: { spent: expenses.totals.total, budget: budget.totals.limit === '0.00' ? null : budget.totals.limit, overBudget: budget.rows.filter((r) => r.level === 'over').map((r) => r.category) } } : {}),
      unplaced,
      ...(profit ? { profit: { netSale: profit.netSale, netProfit: profit.netProfit, margin: profit.netMargin } } : {}),
    };
  }
}
