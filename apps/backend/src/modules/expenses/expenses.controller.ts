import { BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { moneySchema, PERMISSIONS as P } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { imageUpload } from '../content/content.controller.js';
import { ExpensesService, thisMonth } from './expenses.service.js';
import { NetProfitService } from './net-profit.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Use a date like 2026-12-14');
/** Multipart fields arrive as text; the receipt is the optional `image` file. An empty note is no note. */
const expenseSchema = z.object({
  category: text(80),
  amount: moneySchema.refine((v) => /[1-9]/.test(v), 'Enter an amount above zero'),
  date: day,
  paidBy: text(120),
  note: z.string().trim().max(500).optional().transform((v) => v || null),
});
const categoriesSchema = z.object({ categories: z.array(text(60)).min(1, 'Keep at least one category').max(30).refine((l) => new Set(l.map((c) => c.toLowerCase())).size === l.length, 'A category is listed twice') });
/** Unknown or malformed filter values are ignored, so an old or edited link still opens. */
const range = { from: day.optional().catch(undefined), to: day.optional().catch(undefined) };
const listQuery = z.object({ q: z.string().trim().max(120).optional(), category: z.string().max(80).optional(), ...range, page: z.coerce.number().int().min(1).default(1), perPage: z.coerce.number().int().min(1).max(100).default(25) });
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
    return this.expenses.list(q, q.page, q.perPage);
  }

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
  async remove(@Param('id') id: string, @Req() req: AppRequest) { await this.expenses.remove(id, req.user!.id, req.ip); }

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
}
