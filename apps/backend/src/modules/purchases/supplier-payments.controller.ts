import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { PERMISSIONS as P, supplierPaymentInputSchema, supplierPaymentReversalSchema, type SupplierPaymentInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody } from '../../common/zod.js';
import { SupplierPaymentsService } from './supplier-payments.service.js';

/** A payment is never edited or deleted: a wrong one is reversed with a note, and both rows stay on the Supplier's ledger. */
@Controller('admin')
export class SupplierPaymentsController {
  constructor(private readonly payments: SupplierPaymentsService, private readonly audit: AuditService) {}

  @RequirePermission(P.LEDGER_PAY) @Post('suppliers/:id/payments')
  async pay(@Param('id') id: string, @ZBody(supplierPaymentInputSchema) b: SupplierPaymentInput, @Req() req: AppRequest) {
    const r = await this.payments.pay(id, b, req.user!.id);
    await this.audit.log(req.user!.id, 'supplier.payment', 'SupplierPayment', r.id, undefined, { supplierId: id, amount: r.amount, method: r.method, reference: r.reference, advance: b.confirmAdvance && r.isAdvance, balanceAfter: r.balanceAfter }, req.ip);
    return r;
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
}
