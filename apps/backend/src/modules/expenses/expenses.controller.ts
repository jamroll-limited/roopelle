import { BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { dayText as day, EXPENSE_STATUSES, expenseBudgetsSchema, expenseMonthSchema, expensePolicySchema, MONEY_METHODS, moneySchema, monthSchema, PERMISSIONS as P, reasonSchema, recurringExpenseSchema, walletId, type RecurringExpenseInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { imageUpload } from '../content/content.controller.js';
import { expenseCategoriesSchema, ExpensesService, thisMonth } from './expenses.service.js';
import { NetProfitService } from './net-profit.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
/** Multipart fields arrive as text; the receipt is the optional `image` file. An empty note is no note. */
const expenseSchema = z.object({
  category: text(80),
  amount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero'),
  date: day,
  paidBy: text(120),
  note: z.string().trim().max(500).optional().transform((v) => v || null),
  paymentMethod: z.enum([...MONEY_METHODS, '']).optional().transform((v) => (v === undefined ? undefined : v || null)),
  accountId: z.string().trim().max(64).optional().transform((v) => (v === undefined ? undefined : v || null)),
});
const approveSchema = z.object({ accountId: walletId });
const removeSchema = z.object({ note: z.string().trim().max(500).optional() });
const budgetQuery = z.object({ month: monthSchema.optional().catch(undefined) });
const trendQuery = z.object({ months: z.coerce.number().int().min(2).max(12).default(6) });
const categoriesSchema = z.object({ categories: expenseCategoriesSchema });
/** Unknown or malformed filter values are ignored, so an old or edited link still opens. */
const range = { from: day.optional().catch(undefined), to: day.optional().catch(undefined) };
const expenseFilter = {
  q: z.string().trim().max(120).optional(), category: z.string().max(80).optional().transform((v) => v || undefined), ...range,
  status: z.enum(EXPENSE_STATUSES).optional().catch(undefined), method: z.enum(MONEY_METHODS).optional().catch(undefined), accountId: z.string().max(64).optional().transform((v) => v || undefined),
};
const exportQuery = z.object(expenseFilter);
const listQuery = z.object({ ...expenseFilter, page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25) });
const reportQuery = z.object(range);
const profitQuery = z.object({ ...range, page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25) });

/** The month so far unless the caller says otherwise. */
function span(q: { from?: string; to?: string }) {
  const m = thisMonth();
  const from = q.from ?? m.from;
  const to = q.to ?? m.to;
  if (from > to) throw new BadRequestException('The first day is after the last day');
  return { from, to };
}

/** Expenses. Accounts and Managers add (`expense.create`); only `expense.manage` (Accounts) edits, deletes and sets the categories. */
@Controller('admin')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService, private readonly profit: NetProfitService, private readonly audit: AuditService) {}

  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE) @Post('expenses') @UseInterceptors(imageUpload())
  create(@ZBody(expenseSchema) b: z.infer<typeof expenseSchema>, @Req() req: AppRequest, @UploadedFile() receipt?: Express.Multer.File) {
    return this.expenses.create(b, receipt?.buffer, req.user!.id, req.ip);
  }

  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE) @Get('expenses')
  list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) {
    return this.expenses.list(q, q);
  }

  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE) @Get('expenses/export.csv')
  async exportList(@ZQuery(exportQuery) q: z.infer<typeof exportQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.expenses.list(q, null);
    await this.audit.log(req.user!.id, 'expense.list.export', 'Expense', null, undefined, { ...q, rows: r.total }, req.ip);
    this.file(res, 'expenses.csv', csv(['Date', 'Category', 'Amount', 'Status', 'Method', 'Wallet', 'Paid by', 'Note', 'Entered by', 'Decided by', 'Reject reason'], [...r.items.map((x) => [x.date, x.category, x.amount, x.status, x.paymentMethod, x.account?.name, x.paidBy, x.note, x.createdByName, x.decidedByName, x.rejectReason]), ['Total', '', r.totalAmount]]));
  }
  private file(res: Response, name: string, text: string) { res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).send(text); }

  /* The words below are declared before `expenses/:id`, so none is read as an id. */
  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE) @Get('expenses/policy') policy() { return this.expenses.policy(); }
  @RequirePermission(P.EXPENSE_MANAGE) @Put('expenses/policy') savePolicy(@ZBody(expensePolicySchema) b: z.infer<typeof expensePolicySchema>, @Req() req: AppRequest) { return this.expenses.savePolicy(b, req.user!.id, req.ip); }

  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE, P.REPORT_VIEW) @Get('expenses/budgets') budgets(@ZQuery(budgetQuery) q: z.infer<typeof budgetQuery>) { return this.expenses.budgets(q.month); }
  @RequirePermission(P.EXPENSE_MANAGE) @Put('expenses/budgets') saveBudgets(@ZBody(expenseBudgetsSchema) b: z.infer<typeof expenseBudgetsSchema>, @Req() req: AppRequest) { return this.expenses.saveBudgets(b.month, b.items, req.user!.id, req.ip); }

  /** Which months take changes. Closing and reopening one is for whoever may edit App settings or manage Expenses. */
  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE, P.SETTINGS_EDIT) @Get('expenses/months') months() { return this.expenses.months(); }
  @RequireAnyPermission(P.SETTINGS_EDIT, P.EXPENSE_MANAGE) @HttpCode(200) @Post('expenses/months') setMonth(@ZBody(expenseMonthSchema) b: z.infer<typeof expenseMonthSchema>, @Req() req: AppRequest) { return this.expenses.setMonth(b.month, b.open, b.note || null, req.user!.id, req.ip); }

  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE) @Get('expenses/recurring') recurring() { return this.expenses.recurring(); }
  @RequirePermission(P.EXPENSE_MANAGE) @Post('expenses/recurring') addRecurring(@ZBody(recurringExpenseSchema) b: RecurringExpenseInput, @Req() req: AppRequest) { return this.expenses.saveRecurring(null, b, req.user!.id, req.ip); }
  @RequirePermission(P.EXPENSE_MANAGE) @HttpCode(200) @Post('expenses/recurring/generate') generate(@Req() req: AppRequest) { return this.expenses.generate(req.user!.id, req.ip); }
  @RequirePermission(P.EXPENSE_MANAGE) @Put('expenses/recurring/:id') saveRecurring(@Param('id') id: string, @ZBody(recurringExpenseSchema) b: RecurringExpenseInput, @Req() req: AppRequest) { return this.expenses.saveRecurring(id, b, req.user!.id, req.ip); }
  @RequirePermission(P.EXPENSE_MANAGE) @HttpCode(204) @Delete('expenses/recurring/:id') async removeRecurring(@Param('id') id: string, @Req() req: AppRequest) { await this.expenses.removeRecurring(id, req.user!.id, req.ip); }

  @RequirePermission(P.EXPENSE_MANAGE) @HttpCode(200) @Post('expenses/:id/approve') approve(@Param('id') id: string, @ZBody(approveSchema) b: z.infer<typeof approveSchema>, @Req() req: AppRequest) { return this.expenses.decide(id, { approve: true, accountId: b.accountId }, req.user!.id, req.ip); }
  @RequirePermission(P.EXPENSE_MANAGE) @HttpCode(200) @Post('expenses/:id/reject') reject(@Param('id') id: string, @ZBody(reasonSchema) b: z.infer<typeof reasonSchema>, @Req() req: AppRequest) { return this.expenses.decide(id, { approve: false, reason: b.note }, req.user!.id, req.ip); }

  /** The category list. Own route because Accounts cannot read or edit App settings. */
  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE) @Get('expenses/categories')
  categories() {
    return this.expenses.categories();
  }

  @RequirePermission(P.EXPENSE_MANAGE) @Put('expenses/categories')
  saveCategories(@ZBody(categoriesSchema) b: z.infer<typeof categoriesSchema>, @Req() req: AppRequest) { return this.expenses.saveCategories(b.categories, req.user!.id, req.ip); }

  /** Receipts are private to staff who work with Expenses; /media does not serve this folder. */
  @RequireAnyPermission(P.EXPENSE_CREATE, P.EXPENSE_MANAGE) @Get('expenses/image/:file')
  async image(@Param('file') file: string, @Res() res: Response) {
    if (!/^[a-f0-9-]+\.webp$/.test(file)) throw new NotFoundException();
    res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(await this.expenses.receipt(file));
  }

  @RequirePermission(P.EXPENSE_MANAGE) @Patch('expenses/:id') @UseInterceptors(imageUpload())
  update(@Param('id') id: string, @ZBody(expenseSchema) b: z.infer<typeof expenseSchema>, @Req() req: AppRequest, @UploadedFile() receipt?: Express.Multer.File) {
    return this.expenses.update(id, b, receipt?.buffer, req.user!.id, req.ip);
  }

  @RequirePermission(P.EXPENSE_MANAGE) @HttpCode(204) @Delete('expenses/:id')
  async remove(@Param('id') id: string, @ZBody(removeSchema) b: z.infer<typeof removeSchema>, @Req() req: AppRequest) { await this.expenses.remove(id, b.note || null, req.user!.id, req.ip); }

  /** Totals by category for a range of Expense dates; the month so far unless asked. */
  @RequireAnyPermission(P.REPORT_VIEW, P.EXPENSE_MANAGE) @Get('reports/expenses')
  report(@ZQuery(reportQuery) q: z.infer<typeof reportQuery>) {
    const { from, to } = span(q);
    return this.expenses.report(from, to);
  }

  @RequireAnyPermission(P.REPORT_VIEW, P.EXPENSE_MANAGE) @Get('reports/expenses/export.csv')
  async export(@ZQuery(reportQuery) q: z.infer<typeof reportQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const { from, to } = span(q);
    const r = await this.expenses.report(from, to);
    await this.audit.log(req.user!.id, 'expense.export', 'Expense', null, undefined, { from, to, rows: r.rows.length }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="expenses-${from}-to-${to}.csv"`, 'Cache-Control': 'no-store' })
      .send(csv(['Category', 'Expenses', 'Total'], [...r.rows.map((x) => [x.category, x.count, x.total]), ['Total', r.totals.count, r.totals.total]]));
  }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/net-profit')
  netProfit(@ZQuery(profitQuery) q: z.infer<typeof profitQuery>) {
    const { from, to } = span(q);
    return this.profit.report(from, to, q.page, q.perPage);
  }

  /** The last months one after the other, the current one so far. */
  @RequirePermission(P.REPORT_VIEW) @Get('reports/net-profit/trend')
  trend(@ZQuery(trendQuery) q: z.infer<typeof trendQuery>) { return this.profit.trend(q.months); }

  @RequirePermission(P.REPORT_VIEW) @Get('reports/net-profit/export.csv')
  async exportProfit(@ZQuery(reportQuery) q: z.infer<typeof reportQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const { from, to } = span(q); const r = await this.profit.report(from, to, 1, 1); const was = r.previous;
    await this.audit.log(req.user!.id, 'net-profit.export', 'Report', null, undefined, { from, to }, req.ip);
    const line = (label: string, pick: (f: typeof was) => string | null) => [label, pick(r) ?? '', pick(was) ?? ''];
    const neg = (v: string) => (v === '0.00' ? '0.00' : v.startsWith('-') ? v.slice(1) : `-${v}`);
    this.file(res, `net-profit-${from}-to-${to}.csv`, csv(['Profit and loss', `${from} to ${to}`, `${was.from} to ${was.to}`], [
      line('Sales of delivered orders', (f) => f.sales), line('Returns after delivery', (f) => neg(f.returns)), line('Refunds beyond returned goods', (f) => neg(f.refunds)), line('Net sale', (f) => f.netSale), line('Cost of goods', (f) => neg(f.cogs)),
      line('Gross profit', (f) => f.grossProfit), line('Gross margin %', (f) => f.grossMargin), line('Pathao delivery fees', (f) => neg(f.courierDelivery)), line('Pathao COD fees', (f) => neg(f.courierCod)), line('Payment gateway fees', (f) => neg(f.gatewayFees)),
      line('Transfer fees', (f) => neg(f.transferFees)), line('Expenses', (f) => neg(f.expenses)), line('Stock adjustment loss', (f) => neg(f.adjustmentLoss)), line('Net profit', (f) => f.netProfit), line('Net margin %', (f) => f.netMargin),
      [], ['Expenses by category', 'Total', 'Count'], ...r.expenseRows.map((x) => [x.category, x.total, x.count]),
    ]));
  }
}
