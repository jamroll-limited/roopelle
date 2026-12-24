import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { PERMISSIONS as P, supplierPaymentInputSchema, supplierPaymentReversalSchema, type SupplierPaymentInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { listFilter, listPaging } from '../reports/range.js';
import { dhakaDay } from './purchases.service.js';
import { SupplierPaymentsService } from './supplier-payments.service.js';

const paymentFilter = { ...listFilter, supplierId: z.string().max(64).optional().transform((v) => v || undefined) };
const paymentQuery = z.object({ ...paymentFilter, ...listPaging });
const paymentExport = z.object(paymentFilter);

/** A payment is never edited or deleted: a wrong one is reversed with a note, and both rows stay on the Supplier's ledger. */
@Controller('admin')
export class SupplierPaymentsController {
  constructor(private readonly payments: SupplierPaymentsService, private readonly audit: AuditService) {}

  @RequirePermission(P.LEDGER_PAY) @Post('suppliers/:id/payments')
  async pay(@Param('id') id: string, @ZBody(supplierPaymentInputSchema) b: SupplierPaymentInput, @Req() req: AppRequest) {
    const r = await this.payments.pay(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'supplier.payment', 'SupplierPayment', r.id, undefined, { supplierId: id, amount: r.amount, method: r.method, accountId: r.account?.id, reference: r.reference, advance: b.confirmAdvance && r.isAdvance, balanceAfter: r.balanceAfter }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('supplier-payments')
  list(@ZQuery(paymentQuery) q: z.infer<typeof paymentQuery>) { return this.payments.list(q, q); }

  /** Declared before `supplier-payments/:id` so "export.csv" is not read as an id. */
  @RequirePermission(P.LEDGER_VIEW) @Get('supplier-payments/export.csv')
  async exportPayments(@ZQuery(paymentExport) q: z.infer<typeof paymentExport>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.payments.list(q, null);
    await this.audit.log(req.user!.id, 'supplier.payment.export', 'SupplierPayment', null, undefined, { ...q, rows: r.total }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="supplier-payments.csv"', 'Cache-Control': 'no-store' })
      .send(csv(['Paid', 'Supplier', 'Purchase', 'Amount', 'Method', 'Reference', 'Wallet', 'Note', 'Entered by', 'Entry'], [...r.items.map((x) => [dhakaDay(new Date(x.paidAt)), x.supplier.name, x.purchase?.purchaseNumber, x.amount, x.method, x.reference, x.account?.name, x.note, x.createdBy, x.reversalOfId ? 'Reversal' : x.reversed ? 'Payment (reversed)' : 'Payment']), ['Total', '', '', r.totalAmount]]));
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('supplier-payments/:id')
  receipt(@Param('id') id: string) { return this.payments.receipt(id); }

  @RequirePermission(P.LEDGER_PAY) @Post('supplier-payments/:id/reverse')
  async reverse(@Param('id') id: string, @ZBody(supplierPaymentReversalSchema) b: z.infer<typeof supplierPaymentReversalSchema>, @Req() req: AppRequest) {
    const r = await this.payments.reverse(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'supplier.payment.reverse', 'SupplierPayment', id, undefined, { reversalId: r.id, supplierId: r.supplier.id, amount: r.amount, note: b.note, balanceAfter: r.balanceAfter }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('reports/payable')
  payable() { return this.payments.payable(); }

  @RequirePermission(P.LEDGER_VIEW) @Get('reports/payable/export.csv')
  async export(@Req() req: AppRequest, @Res() res: Response) {
    const r = await this.payments.payable();
    await this.audit.log(req.user!.id, 'supplier.payable.export', 'Supplier', null, undefined, { rows: r.rows.length }, req.ip);
    const head = ['Supplier', 'Phone', 'Opening balance', 'Purchased', 'Paid', 'Returned', 'Balance', 'Status'];
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="supplier-payable.csv"', 'Cache-Control': 'no-store' })
      .send(csv(head, [...r.rows.map((x) => [x.name, x.phone, x.openingBalance, x.totalPurchased, x.totalPaid, x.totalReturned, x.balance, x.isAdvance ? 'Advance to Supplier' : 'To pay']), ['Total', '', '', '', '', '', r.totals.balance, `To pay ${r.totals.toPay}, advance ${r.totals.advance}`]]));
  }

  /** The same debt invoice by invoice: how old each one is and when it was due. */
  @RequirePermission(P.LEDGER_VIEW) @Get('reports/payable/invoices.csv')
  async exportInvoices(@Req() req: AppRequest, @Res() res: Response) {
    const rows = (await this.payments.payable()).rows.flatMap((r) => r.open.map((o) => [r.name, r.phone, o.label, o.invoiceNo, o.date, o.ageDays, o.total, o.remaining, r.creditDays, o.dueInDays === null ? '' : o.dueInDays < 0 ? `${-o.dueInDays} days overdue` : `Due in ${o.dueInDays} days`]));
    await this.audit.log(req.user!.id, 'supplier.payable.export', 'Supplier', null, undefined, { invoices: rows.length }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="supplier-invoices-to-pay.csv"', 'Cache-Control': 'no-store' })
      .send(csv(['Supplier', 'Phone', 'Purchase', 'Supplier invoice', 'Invoice date', 'Age (days)', 'Total', 'Still to pay', 'Credit days', 'Due'], rows));
  }
}
