import { Controller, Delete, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import { ACCOUNT_CATEGORIES, accountTransferInputSchema, cashClosingInputSchema, dayText, financialAccountInputSchema, idSchema, openingAdjustmentSchema, PERMISSIONS as P, placeInWalletSchema, reasonSchema, type AccountTransferInput, type CashClosingInput, type FinancialAccountInput, type OpeningAdjustmentInput, type PlaceInWalletInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { range, reportRange } from '../reports/range.js';
import { AccountsService } from './accounts.service.js';
import { AccountsOverviewService } from './overview.service.js';
import { UnplacedService } from './unplaced.service.js';

const paging = { page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(200).default(50) };
/** Unknown filter values are ignored, so an old or edited link still opens. */
const bookFilter = {
  ...range, category: z.enum(ACCOUNT_CATEGORIES).optional().catch(undefined), direction: z.enum(['IN', 'OUT']).optional().catch(undefined),
  q: z.string().trim().max(120).optional().transform((v) => v || undefined),
};
const accountId = z.string().max(64).optional().transform((v) => v || undefined);
const bookQuery = z.object({ ...bookFilter, accountId, ...paging });
const statementQuery = z.object({ ...bookFilter, ...paging });
const pageQuery = z.object(paging);
const flowQuery = z.object({ accountId });
const closingQuery = z.object({ accountId, ...paging });
const expectedQuery = z.object({ accountId: idSchema, day: dayText });
type Reason = z.infer<typeof reasonSchema>;

/** Wallets, cashbook, transfers and daily closing. Reading needs `account.view`; anything that changes a wallet by hand needs `account.manage`. */
@Controller('admin/accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService, private readonly summary: AccountsOverviewService, private readonly unplaced: UnplacedService, private readonly audit: AuditService) {}

  @RequirePermission(P.ACCOUNT_VIEW) @Get('overview') overview(@Req() req: AppRequest) { return this.summary.overview(req.user!.permissions); }
  /** The month so far, day by day, of all wallets or one. */
  @RequirePermission(P.ACCOUNT_VIEW) @Get('cash-flow') cashFlow(@ZQuery(flowQuery) q: z.infer<typeof flowQuery>) { return this.summary.cashFlow(q.accountId); }

  /** Names for the wallet pickers: anyone who records or views money, never with a balance. */
  @RequireAnyPermission(P.ACCOUNT_VIEW, P.ADVANCE_VERIFY, P.ORDER_REFUND, P.LEDGER_VIEW, P.LEDGER_RECEIVE, P.LEDGER_PAY, P.EXPENSE_CREATE, P.EXPENSE_MANAGE, P.PURCHASE_MANAGE, P.PURCHASE_APPROVE) @Get('options')
  options() { return this.accounts.options(); }

  /** Money on record that is in no wallet. */
  @RequirePermission(P.ACCOUNT_VIEW) @Get('unplaced') listUnplaced(@ZQuery(pageQuery) q: z.infer<typeof pageQuery>) { return this.unplaced.list(q); }
  @RequirePermission(P.ACCOUNT_MANAGE) @HttpCode(200) @Post('unplaced/place') async place(@ZBody(placeInWalletSchema) b: PlaceInWalletInput, @Req() req: AppRequest) {
    const r = await this.unplaced.place(b, req.user!.id);
    await this.audit.log(req.user!.id, 'account.place', 'FinancialAccount', b.accountId, undefined, r, req.ip);
    return r;
  }

  @RequirePermission(P.ACCOUNT_VIEW) @Get('wallets') wallets() { return this.accounts.wallets(); }

  @RequirePermission(P.ACCOUNT_MANAGE) @Post('wallets')
  async create(@ZBody(financialAccountInputSchema) b: FinancialAccountInput, @Req() req: AppRequest) {
    const w = await this.accounts.save(null, b);
    await this.audit.log(req.user!.id, 'account.create', 'FinancialAccount', w.id, undefined, w, req.ip);
    return w;
  }

  @RequirePermission(P.ACCOUNT_VIEW) @Get('wallets/:id') wallet(@Param('id') id: string) { return this.accounts.wallet(id); }

  @RequirePermission(P.ACCOUNT_MANAGE) @Put('wallets/:id')
  async update(@Param('id') id: string, @ZBody(financialAccountInputSchema) b: FinancialAccountInput, @Req() req: AppRequest) {
    const before = await this.accounts.wallet(id);
    const w = await this.accounts.save(id, b);
    await this.audit.log(req.user!.id, 'account.update', 'FinancialAccount', id, before, w, req.ip);
    return w;
  }

  @RequirePermission(P.ACCOUNT_MANAGE) @HttpCode(204) @Delete('wallets/:id')
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    const w = await this.accounts.remove(id);
    await this.audit.log(req.user!.id, 'account.delete', 'FinancialAccount', id, w, undefined, req.ip);
  }

  @RequirePermission(P.ACCOUNT_MANAGE) @Post('wallets/:id/opening-adjustment')
  async adjust(@Param('id') id: string, @ZBody(openingAdjustmentSchema) b: OpeningAdjustmentInput, @Req() req: AppRequest) {
    const w = await this.accounts.adjustOpening(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'account.opening-adjustment', 'FinancialAccount', id, undefined, { ...b, balance: w.balance }, req.ip);
    return w;
  }

  @RequirePermission(P.ACCOUNT_VIEW) @Get('wallets/:id/statement')
  async statement(@Param('id') id: string, @ZQuery(statementQuery) q: z.infer<typeof statementQuery>) {
    const wallet = await this.accounts.wallet(id);
    return { wallet, ...(await this.accounts.cashbook({ ...q, ...reportRange(q), accountId: id }, q)) };
  }

  @RequirePermission(P.ACCOUNT_VIEW) @Get('cashbook')
  cashbook(@ZQuery(bookQuery) q: z.infer<typeof bookQuery>) { return this.accounts.cashbook({ ...q, ...reportRange(q) }, q); }

  /** The cashbook, or one wallet's statement with `accountId`: every line the filters keep, with the opening and closing balance around them. */
  @RequirePermission(P.ACCOUNT_VIEW) @Get('cashbook/export.csv')
  async export(@ZQuery(bookQuery) q: z.infer<typeof bookQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const b = await this.accounts.cashbook({ ...q, ...reportRange(q) }, null);
    await this.audit.log(req.user!.id, 'account.cashbook.export', 'AccountTransaction', null, undefined, { from: b.from, to: b.to, accountId: q.accountId, rows: b.total }, req.ip);
    const head = ['Date', 'Wallet', 'Category', 'Reference', 'Note', 'Money in', 'Money out', 'Balance', 'Entered by'];
    const rows = b.items.map((x) => [dhakaDay(new Date(x.occurredAt)), x.accountName, x.kind === 'OPENING' ? 'OPENING' : `${x.category}${x.isReversal ? ' (reversal)' : ''}`, x.referenceNumber, x.note, x.direction === 'IN' ? x.amount : '', x.direction === 'OUT' ? x.amount : '', x.balance, x.createdBy]);
    const filtered = !!(q.category || q.direction || q.q);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="cashbook-${b.from}-to-${b.to}.csv"`, 'Cache-Control': 'no-store' })
      .send(csv(head, [
        ['Opening balance', '', '', '', '', '', '', b.opening, ''],
        ...rows,
        ...(filtered ? [['Filtered entry totals', '', '', '', '', b.filtered.moneyIn, b.filtered.moneyOut, '', '']] : []),
        ['Closing balance', '', '', '', '', b.moneyIn, b.moneyOut, b.closing, ''],
      ]));
  }

  @RequirePermission(P.ACCOUNT_VIEW) @Get('transfers') transfers(@ZQuery(pageQuery) q: z.infer<typeof pageQuery>) { return this.accounts.transfers(q.page, q.perPage); }

  @RequirePermission(P.ACCOUNT_MANAGE) @Post('transfers')
  async transfer(@ZBody(accountTransferInputSchema) b: AccountTransferInput, @Req() req: AppRequest) {
    const t = await this.accounts.transfer(b, req.user!.id);
    await this.audit.log(req.user!.id, 'account.transfer', 'AccountTransfer', t.id, undefined, t, req.ip);
    return t;
  }

  @RequirePermission(P.ACCOUNT_MANAGE) @Post('transfers/:id/reverse')
  async reverseTransfer(@Param('id') id: string, @ZBody(reasonSchema) b: Reason, @Req() req: AppRequest) {
    const t = await this.accounts.reverseTransfer(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'account.transfer.reverse', 'AccountTransfer', id, undefined, { reversalId: t.id, amount: t.amount, fee: t.fee, note: b.note }, req.ip);
    return t;
  }

  @RequirePermission(P.ACCOUNT_VIEW) @Get('closings') closings(@ZQuery(closingQuery) q: z.infer<typeof closingQuery>) { return this.accounts.closings(q, q.page, q.perPage); }
  @RequirePermission(P.ACCOUNT_VIEW) @Get('closings/expected') expected(@ZQuery(expectedQuery) q: z.infer<typeof expectedQuery>) { return this.accounts.expected(q.accountId, q.day); }

  @RequirePermission(P.ACCOUNT_MANAGE) @Post('closings')
  async close(@ZBody(cashClosingInputSchema) b: CashClosingInput, @Req() req: AppRequest) {
    const c = await this.accounts.close(b, req.user!.id);
    await this.audit.log(req.user!.id, 'account.close-day', 'DailyCashClosing', c.id, undefined, c, req.ip);
    return c;
  }

  @RequirePermission(P.ACCOUNT_MANAGE) @Post('closings/:id/reopen')
  async reopen(@Param('id') id: string, @ZBody(reasonSchema) b: Reason, @Req() req: AppRequest) {
    const c = await this.accounts.reopen(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'account.reopen-day', 'DailyCashClosing', id, undefined, { day: c.day, accountId: c.accountId, note: b.note }, req.ip);
    return c;
  }
}
