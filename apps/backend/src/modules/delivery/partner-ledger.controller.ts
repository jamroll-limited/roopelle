import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { cashReceiptInputSchema, cashReceiptReversalSchema, PERMISSIONS as P, type CashReceiptInput } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { listFilter, listPaging } from '../reports/range.js';
import { PartnerLedgerService } from './partner-ledger.service.js';

const receiptFilter = { ...listFilter, partnerId: z.string().max(64).optional().transform((v) => v || undefined) };
const receiptQuery = z.object({ ...receiptFilter, ...listPaging });
const receiptExport = z.object(receiptFilter);
const statementQuery = z.object({ from: listFilter.from, to: listFilter.to, q: listFilter.q, kind: z.enum(['CASH_COLLECTED', 'DELIVERY_CHARGE', 'COD_FEE', 'PATHAO_PAYOUT', 'MISSING_GOODS', 'PAYMENT', 'REVERSAL']).optional().catch(undefined) });

/** A Cash receipt is never edited or deleted: a wrong one is reversed with a note, and both rows stay on the Delivery partner's ledger. */
@Controller('admin')
export class PartnerLedgerController {
  constructor(private readonly ledger: PartnerLedgerService, private readonly audit: AuditService) {}

  /** Accounts takes the cash a Delivery man hands over; the oldest unpaid orders are paid first. */
  @RequirePermission(P.LEDGER_RECEIVE) @Post('delivery-partners/:partnerId/cash-receipts')
  async receive(@Param('partnerId') partnerId: string, @ZBody(cashReceiptInputSchema) b: CashReceiptInput, @Req() req: AppRequest) {
    const r = await this.ledger.receive(partnerId, b, req.user!.id);
    await this.audit.log(req.user!.id, 'partner.cash-receipt', 'PartnerPayment', r.id, undefined, { partnerId, voucher: r.voucherNumber, amount: r.amount, method: r.method, accountId: r.account?.id, orders: r.orders.length, unallocated: r.unallocated, balanceAfter: r.balanceAfter }, req.ip);
    return r;
  }

  /** The counter's picker; declared before `cash-receipts/:id` so "partners" is not read as an id. */
  @RequireAnyPermission(P.LEDGER_VIEW, P.LEDGER_RECEIVE) @Get('cash-receipts/partners')
  partners() { return this.ledger.partners(); }

  @RequirePermission(P.LEDGER_VIEW) @Get('cash-receipts')
  receipts(@ZQuery(receiptQuery) q: z.infer<typeof receiptQuery>) { return this.ledger.receipts(q, q); }

  @RequirePermission(P.LEDGER_VIEW) @Get('cash-receipts/export.csv')
  async exportReceipts(@ZQuery(receiptExport) q: z.infer<typeof receiptExport>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.ledger.receipts(q, null);
    await this.audit.log(req.user!.id, 'partner.cash-receipt.export', 'PartnerPayment', null, undefined, { ...q, rows: r.total }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="cash-receipts.csv"', 'Cache-Control': 'no-store' })
      .send(csv(['Received', 'Voucher', 'Delivery partner', 'Amount', 'Method', 'Reference', 'Wallet', 'Note', 'Entered by'], [...r.items.map((x) => [dhakaDay(new Date(x.receivedAt)), x.voucherNumber ?? `Reversal of ${x.reversalOfVoucher}`, x.partner.name, x.amount, x.method, x.reference, x.account?.name, x.note, x.createdBy]), ['Total', '', '', r.totalAmount]]));
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('cash-receipts/:id')
  receipt(@Param('id') id: string) { return this.ledger.receipt(id); }

  @RequirePermission(P.LEDGER_RECEIVE) @Post('cash-receipts/:id/reverse')
  async reverse(@Param('id') id: string, @ZBody(cashReceiptReversalSchema) b: z.infer<typeof cashReceiptReversalSchema>, @Req() req: AppRequest) {
    const r = await this.ledger.reverse(id, b.note, req.user!.id);
    await this.audit.log(req.user!.id, 'partner.cash-receipt.reverse', 'PartnerPayment', id, undefined, { reversalId: r.id, partnerId: r.partner.id, voucher: r.reversalOfVoucher, amount: r.amount, note: b.note, balanceAfter: r.balanceAfter }, req.ip);
    return r;
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('partner-ledger/:partnerId')
  statement(@Param('partnerId') id: string, @ZQuery(statementQuery) q: z.infer<typeof statementQuery>) { return this.ledger.statement(id, q); }

  @RequirePermission(P.LEDGER_VIEW) @Get('partner-ledger/:partnerId/export.csv')
  async exportStatement(@Param('partnerId') id: string, @ZQuery(statementQuery) q: z.infer<typeof statementQuery>, @Req() req: AppRequest, @Res() res: Response) {
    const r = await this.ledger.statement(id, q);
    await this.audit.log(req.user!.id, 'partner.ledger.export', 'DeliveryPartner', id, undefined, { ...q, rows: r.total }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="partner-ledger.csv"', 'Cache-Control': 'no-store' })
      .send(csv(['Date', 'Entry', 'Order', 'Voucher', 'Note', 'Amount', 'Balance'], [[q.from ?? '', 'Opening balance', '', '', r.partner.name, '', r.opening], ...r.lines.map((l) => [dhakaDay(new Date(l.date)), l.kind, l.orderNumber, l.voucherNumber, l.note, l.amount, l.balance]), [q.to ?? '', 'Closing balance', '', '', '', '', r.closing]]));
  }

  @RequirePermission(P.LEDGER_VIEW) @Get('reports/receivable')
  receivable() { return this.ledger.receivable(); }

  @RequirePermission(P.LEDGER_VIEW) @Get('reports/receivable/export.csv')
  async export(@Req() req: AppRequest, @Res() res: Response) {
    const r = await this.ledger.receivable();
    await this.audit.log(req.user!.id, 'partner.receivable.export', 'DeliveryPartner', null, undefined, { rows: r.rows.length, orders: r.totals.orders }, req.ip);
    const head = ['Delivery partner', 'Phone', 'Order', 'Outcome reported', 'Days', 'Charged', 'Paid', 'Remaining'];
    const rows = r.rows.flatMap((p) => [
      ...p.orders.map((o) => [p.name, p.phone, o.orderNumber, dhakaDay(new Date(o.outcomeAt)), o.ageDays, o.charged, o.paid, o.remaining]),
      [`${p.name} total`, '', '', '', '', '', '', p.balance],
    ]);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="partner-receivable.csv"', 'Cache-Control': 'no-store' })
      .send(csv(head, [...rows, ['Total', '', '', '', '', '', '', r.totals.balance]]));
  }
}
