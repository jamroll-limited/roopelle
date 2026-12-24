import { Controller, Get, HttpCode, NotFoundException, Param, Post, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ADVANCE_STATUSES, advanceBulkVerifySchema, advanceInputSchema, advanceRejectSchema, advanceVerifySchema, PERMISSIONS as P, reasonSchema, REFUND_STATUSES, refundInputSchema, refundPaySchema, type AdvanceInput, type RefundInput, type RefundPayInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { imageUpload } from '../content/content.controller.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { listFilter, listPaging } from '../reports/range.js';
import { AdvancesService } from './advances.service.js';

const advanceFilter = { ...listFilter, status: z.enum([...ADVANCE_STATUSES, 'ALL']).default('PENDING') };
/** Without `page` the answer is the plain list of up to 200 it always was; with it, a page with totals. */
const listQuery = z.object({ ...advanceFilter, page: z.coerce.number().int().min(1).optional(), perPage: listPaging.perPage });
const advanceExport = z.object(advanceFilter);
const refundFilter = { ...listFilter, status: z.enum([...REFUND_STATUSES, 'ALL']).default('ALL') };
const refundQuery = z.object({ ...refundFilter, ...listPaging });
const refundExport = z.object(refundFilter);
const takenQuery = z.object({ transactionId: z.string().trim().min(1).max(120) });
const one = <T extends string>(s: T | 'ALL') => (s === 'ALL' ? undefined : s as Exclude<T, 'ALL'>);
const file = (res: Response, name: string, text: string) => res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).send(text);

/** Advances (order team records, Accounts verifies) and Refund records (Accounts). Each change is audited and writes an Order log row in the service. */
@Controller('admin')
export class AdvancesController {
  constructor(private readonly advances: AdvancesService, private readonly audit: AuditService) {}

  @RequirePermission(P.ADVANCE_CREATE) @Post('orders/:id/advances') @UseInterceptors(imageUpload())
  async record(@Param('id') id: string, @ZBody(advanceInputSchema) b: AdvanceInput, @Req() req: AppRequest, @UploadedFile() proof?: Express.Multer.File) {
    const a = await this.advances.record(id, b, req.user!.id, proof?.buffer);
    await this.audit.log(req.user!.id, 'advance.create', 'Advance', a.id, undefined, { orderId: id, method: a.method, transactionId: a.transactionId, amount: a.amount }, req.ip);
    return a;
  }

  /** Accounts' "Advances to verify" list. */
  @RequirePermission(P.ADVANCE_VERIFY) @Get('advances')
  list(@ZQuery(listQuery) q: z.infer<typeof listQuery>) {
    if (q.page === undefined && q.status !== 'ALL') return this.advances.list(q.status);
    return this.advances.search({ ...q, status: one(q.status) }, { page: q.page ?? 1, perPage: q.perPage });
  }

  @RequirePermission(P.ADVANCE_VERIFY) @Get('advances/export.csv')
  async export(@ZQuery(advanceExport) q: z.infer<typeof advanceExport>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.advances.search({ ...q, status: one(q.status) }, null);
    await this.audit.log(req.user!.id, 'advance.export', 'Advance', null, undefined, { ...q, rows: r.total }, req.ip);
    file(res, 'advances.csv', csv(['Recorded', 'Order', 'Method', 'Transaction ID', 'Sender', 'Amount', 'Status', 'Wallet', 'Recorded by', 'Verified by', 'Rejected by', 'Reason'],
      [...r.items.map((a) => [dhakaDay(new Date(a.createdAt)), a.orderNumber, a.method, a.transactionId, a.senderPhone, a.amount, a.status, a.account?.name, a.createdBy, a.verifiedBy, a.rejectedBy, a.rejectReason]), ['Total', '', '', '', '', r.totalAmount]]));
  }

  /** Whether a transaction ID is already recorded, asked while it is typed. */
  @RequireAnyPermission(P.ADVANCE_CREATE, P.ADVANCE_VERIFY) @Get('advances/check') check(@ZQuery(takenQuery) q: z.infer<typeof takenQuery>) { return this.advances.taken(q.transactionId); }

  /** Payment screenshots are private to staff who work with Advances; /media does not serve this folder. */
  @RequireAnyPermission(P.ADVANCE_CREATE, P.ADVANCE_VERIFY) @Get('advances/image/:file')
  async image(@Param('file') name: string, @Res() res: Response) {
    if (!/^[a-f0-9-]+\.webp$/.test(name)) throw new NotFoundException();
    res.set({ 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(await this.advances.proof(name));
  }

  @RequirePermission(P.ADVANCE_VERIFY) @HttpCode(200) @Post('advances/bulk-verify')
  async bulkVerify(@ZBody(advanceBulkVerifySchema) b: z.infer<typeof advanceBulkVerifySchema>, @Req() req: AppRequest) {
    const r = await this.advances.verifyMany(b.ids, req.user!.id, b.accountId);
    for (const a of r.verified) await this.audit.log(req.user!.id, 'advance.verify', 'Advance', a.id, { status: 'PENDING' }, { status: a.status, amount: a.amount, accountId: a.account?.id, bulk: true }, req.ip);
    return r;
  }

  @RequirePermission(P.ADVANCE_VERIFY) @Post('advances/:id/verify')
  async verify(@Param('id') id: string, @ZBody(advanceVerifySchema) b: z.infer<typeof advanceVerifySchema>, @Req() req: AppRequest) {
    const a = await this.advances.verify(id, req.user!.id, b.accountId);
    await this.audit.log(req.user!.id, 'advance.verify', 'Advance', id, { status: 'PENDING' }, { status: a.status, amount: a.amount, accountId: a.account?.id }, req.ip);
    return a;
  }

  @RequirePermission(P.ADVANCE_VERIFY) @Post('advances/:id/reject')
  async reject(@Param('id') id: string, @ZBody(advanceRejectSchema) b: z.infer<typeof advanceRejectSchema>, @Req() req: AppRequest) {
    const a = await this.advances.reject(id, b.reason, req.user!.id);
    await this.audit.log(req.user!.id, 'advance.reject', 'Advance', id, undefined, { status: a.status, amount: a.amount, reason: b.reason }, req.ip);
    return a;
  }

  @RequirePermission(P.ORDER_REFUND) @Post('orders/:id/refunds')
  async refund(@Param('id') id: string, @ZBody(refundInputSchema) b: RefundInput, @Req() req: AppRequest) {
    const r = await this.advances.refund(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'order.refund', 'Order', id, undefined, { refundId: r.id, amount: r.amount, method: r.method, reference: r.reference, status: r.status, accountId: r.account?.id }, req.ip);
    return r;
  }

  @RequirePermission(P.ORDER_REFUND) @Get('refunds')
  refunds(@ZQuery(refundQuery) q: z.infer<typeof refundQuery>) { return this.advances.refunds({ ...q, status: one(q.status) }, q); }

  @RequirePermission(P.ORDER_REFUND) @Get('refunds/export.csv')
  async exportRefunds(@ZQuery(refundExport) q: z.infer<typeof refundExport>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.advances.refunds({ ...q, status: one(q.status) }, null);
    await this.audit.log(req.user!.id, 'refund.export', 'Refund', null, undefined, { ...q, rows: r.total }, req.ip);
    file(res, 'refunds.csv', csv(['Recorded', 'Order', 'Amount', 'Status', 'Method', 'Reference', 'Wallet', 'Paid on', 'Paid by', 'Recorded by', 'Note', 'Cancel reason'],
      [...r.items.map((x) => [dhakaDay(new Date(x.createdAt)), x.orderNumber, x.amount, x.status, x.method, x.reference, x.account?.name, x.paidAt && dhakaDay(new Date(x.paidAt)), x.paidBy, x.createdBy, x.note, x.cancelReason]), ['Total', '', r.totalAmount]]));
  }

  @RequirePermission(P.ORDER_REFUND) @Post('refunds/:id/pay')
  async payRefund(@Param('id') id: string, @ZBody(refundPaySchema) b: RefundPayInput, @Req() req: AppRequest) {
    const r = await this.advances.payRefund(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'refund.pay', 'Refund', id, { status: 'PENDING' }, { status: r.status, amount: r.amount, method: r.method, reference: r.reference, accountId: r.account?.id }, req.ip);
    return r;
  }

  @RequirePermission(P.ORDER_REFUND) @Post('refunds/:id/cancel')
  async cancelRefund(@Param('id') id: string, @ZBody(reasonSchema) b: z.infer<typeof reasonSchema>, @Req() req: AppRequest) {
    const r = await this.advances.cancelRefund(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'refund.cancel', 'Refund', id, undefined, { status: r.status, amount: r.amount, reason: b.note }, req.ip);
    return r;
  }
}
