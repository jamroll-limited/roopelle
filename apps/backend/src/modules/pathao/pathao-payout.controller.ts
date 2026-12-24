import { BadRequestException, Controller, Get, HttpCode, Param, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { pathaoDepositSchema, PERMISSIONS as P, reasonSchema, type PathaoDepositInput } from '@roopelle/shared';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { listFilter, listPaging } from '../reports/range.js';
import { PathaoPayoutService, UNPAID_AFTER_DAYS } from './pathao-payout.service.js';

const resolveSchema = z.object({ note: z.string().trim().min(1, 'Write what was done about it').max(500) });
/** The form around the file: the wallet Pathao paid into, if somebody chose one. */
const uploadSchema = z.object({ accountId: z.string().trim().max(64).optional(), receivedAt: z.union([z.literal(''), pathaoDepositSchema.shape.receivedAt]).optional() });
const historyFilter = { from: listFilter.from, to: listFilter.to, q: listFilter.q, waiting: z.enum(['1']).optional().catch(undefined) };
const historyQuery = z.object({ ...historyFilter, ...listPaging });
const historyExport = z.object(historyFilter);
const unpaidQuery = z.object({ days: z.coerce.number().int().min(0).max(1000).default(UNPAID_AFTER_DAYS) });
const file = (res: Response, name: string, text: string) => res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).send(text);

/** Pathao payouts for Accounts: the paid-invoice file, what needs a person, and the Unpaid by Pathao report. The webhook side is in pathao.service.ts. */
@Controller('admin/pathao/payouts')
export class PathaoPayoutController {
  constructor(private readonly payouts: PathaoPayoutService, private readonly audit: AuditService) {}

  /** A paid-invoice CSV (multipart field `file`). Every row is posted or listed on its own; the result says which. */
  @RequirePermission(P.LEDGER_RECEIVE) @HttpCode(200) @Post('upload') @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async upload(@Req() req: AppRequest, @ZBody(uploadSchema) b: z.infer<typeof uploadSchema>, @UploadedFile() f?: Express.Multer.File) {
    if (!f) throw new BadRequestException('No file uploaded');
    const r = await this.payouts.upload(f.buffer, req.user!.id, b.accountId ? { accountId: b.accountId, receivedAt: b.receivedAt || null } : undefined);
    await this.audit.log(req.user!.id, 'pathao.payout.upload', 'PathaoPayoutLine', null, undefined, { fileName: f.originalname, matched: r.matched, alreadyPosted: r.alreadyPosted, unmatched: r.unmatched, differences: r.differences, accountId: b.accountId, deposits: r.deposits }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('issues') issues() { return this.payouts.issues(); }

  @RequirePermission(P.LEDGER_RECEIVE) @HttpCode(200) @Post('issues/:id/resolve') async resolve(@Param('id') id: string, @ZBody(resolveSchema) b: z.infer<typeof resolveSchema>, @Req() req: AppRequest) {
    const r = await this.payouts.resolve(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'pathao.payout.resolve', 'PathaoPayoutIssue', id, undefined, { note: b.note }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('history') history(@ZQuery(historyQuery) q: z.infer<typeof historyQuery>) { return this.payouts.history({ ...q, waiting: !!q.waiting }, q); }

  @RequirePermission(P.LEDGER_VIEW) @Get('history/export.csv') async exportHistory(@ZQuery(historyExport) q: z.infer<typeof historyExport>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.payouts.history({ ...q, waiting: !!q.waiting }, null);
    await this.audit.log(req.user!.id, 'pathao.payout.export', 'PathaoPayoutLine', null, undefined, { ...q, rows: r.total }, req.ip);
    file(res, 'pathao-payouts.csv', csv(['Invoice', 'Posted', 'Orders', 'Collected', 'Delivery fee', 'COD fee', 'Net payout', 'In wallet', 'Not in a wallet'],
      [...r.items.map((x) => [x.invoiceId, dhakaDay(new Date(x.postedAt)), x.orders, x.collected, x.deliveryCharge, x.codFee, x.payout, x.deposits.map((d) => d.account.name).join(', '), x.waiting]), ['Total', '', '', '', '', '', r.totals.payout, '', r.totals.waiting]]));
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('history/:invoiceId') lines(@Param('invoiceId') id: string) { return this.payouts.invoiceLines(id); }

  /** Says which wallet Pathao paid an invoice into. */
  @RequirePermission(P.LEDGER_RECEIVE) @Post('history/:invoiceId/deposit') async deposit(@Param('invoiceId') id: string, @ZBody(pathaoDepositSchema) b: PathaoDepositInput, @Req() req: AppRequest) {
    const r = await this.payouts.deposit(id, b, req.user!.id);
    if (!r) throw new BadRequestException('Nothing of this invoice is waiting for a wallet');
    await this.audit.log(req.user!.id, 'pathao.payout.deposit', 'AccountTransaction', r.id, undefined, { invoiceId: id, amount: r.amount, orders: r.orders, accountId: b.accountId }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_RECEIVE) @Post('deposits/:id/reverse') async reverseDeposit(@Param('id') id: string, @ZBody(reasonSchema) b: z.infer<typeof reasonSchema>, @Req() req: AppRequest) {
    const r = await this.payouts.reverseDeposit(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'pathao.payout.deposit.reverse', 'AccountTransaction', id, undefined, { invoiceId: r.invoiceId, note: b.note }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('unpaid') unpaid(@ZQuery(unpaidQuery) q: z.infer<typeof unpaidQuery>) { return this.payouts.unpaid(q.days); }

  @RequirePermission(P.LEDGER_VIEW) @Get('unpaid/export.csv') async exportUnpaid(@ZQuery(unpaidQuery) q: z.infer<typeof unpaidQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const rows = await this.payouts.unpaid(q.days);
    await this.audit.log(req.user!.id, 'pathao.unpaid.export', 'Consignment', null, undefined, { ...q, rows: rows.length }, req.ip);
    file(res, 'pathao-unpaid.csv', csv(['Order', 'Consignment', 'Invoice', 'Delivered', 'Days waiting', 'Collected', 'Pathao fee', 'Expected'], rows.map((x) => [x.orderNumber, x.consignmentId, x.invoiceId, dhakaDay(new Date(x.deliveredAt)), x.ageDays, x.collected, x.fee, x.expected])));
  }
}
