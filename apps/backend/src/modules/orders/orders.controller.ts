import { Body, Controller, Get, HttpCode, Logger, Param, Post, Query, Req, Res } from '@nestjs/common';
import { checkoutSchema, incompleteCheckoutSchema, trackOrderSchema, type CheckoutInput, type IncompleteCheckoutInput, type SessionUserDTO } from '@roopelle/shared';
import type { Response } from 'express';
import { cookieOptions, CurrentUser, ORDER_ACCESS_COOKIE, RateLimit, RequireAuth, SkipOriginCheck, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { config } from '../../config.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { IncompleteOrdersService } from '../drop/incomplete-orders.service.js';
import { OrdersService, orderDto, orderInclude, orderNumber } from './orders.service.js';
import { paymentCatalogue } from './payments.js';

@Controller()
export class OrdersController {
  private readonly log = new Logger('Payments');
  constructor(private readonly orders: OrdersService, private readonly incomplete: IncompleteOrdersService, private readonly db: PrismaService) {}
  @Get('checkout/payment-methods') methods() { return paymentCatalogue(); }
  @RateLimit(20, 600) @Post('checkout')
  async place(@ZBody(checkoutSchema) b: CheckoutInput, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const r = await this.orders.place(req, b);
    // Keep guest access across payment-gateway redirects (including mobile app switches that return in a new tab).
    res.cookie(ORDER_ACCESS_COOKIE, r.accessToken, cookieOptions(1));
    return r;
  }
  /** Autosave from the checkout page. The limit is per IP address and many mobile customers share one, so it is generous. */
  @RateLimit(120, 600) @HttpCode(200) @Post('checkout/incomplete') saveIncomplete(@ZBody(incompleteCheckoutSchema) b: IncompleteCheckoutInput, @Req() req: AppRequest) { return this.incomplete.capture(req, b); }
  @RateLimit(60, 600) @Get('orders/:number')
  view(@Param('number') n: string, @Query('token') token: string | undefined, @Query('check') check: string | undefined, @Req() req: AppRequest) {
    return this.orders.view(n, req, typeof token === 'string' ? token : undefined, check === '1');
  }
  @RateLimit(15, 600) @HttpCode(200) @Post('orders/track') track(@ZBody(trackOrderSchema) b: { orderNumber: string; email?: string; phone?: string }) { return this.orders.track(b.orderNumber, b.email, b.phone); }
  @RequireAuth() @Get('account/orders') async mine(@CurrentUser() u: SessionUserDTO) {
    const rows = await this.db.order.findMany({ where: { userId: u.id }, orderBy: { placedAt: 'desc' }, take: 100, include: orderInclude });
    return rows.map(orderDto);
  }
  @RequireAuth() @HttpCode(200) @Post('account/orders/:number/cancel') cancel(@Param('number') n: string, @CurrentUser() u: SessionUserDTO) { return this.orders.cancelOwn(n, u.id); }

  @SkipOriginCheck() @HttpCode(200) @Post('payments/sslcommerz/ipn')
  async ipn(@Body() b: Record<string, string>) { await this.orders.confirmOnlinePayment('sslcommerz', String(b.tran_id), b.val_id, b.status); return { ok: true }; }
  @SkipOriginCheck() @Post('payments/sslcommerz/return')
  async ret(@Body() b: Record<string, string>, @Res() res: Response) {
    const o = await this.orders.confirmOnlinePayment('sslcommerz', String(b.tran_id), b.val_id, b.status);
    const fresh = await this.db.order.findUniqueOrThrow({ where: { id: o.id } });
    res.redirect(303, `${config.STOREFRONT_URL}/order/${orderNumber(fresh.number)}?payment=${fresh.paymentStatus === 'PAID' ? 'success' : String(b.status).toUpperCase() === 'CANCELLED' ? 'cancelled' : 'failed'}`);
  }

  /** PayStation posts here after a successful payment. Nothing in the body is trusted but the invoice number to look up; an error answer makes it try again. */
  @SkipOriginCheck() @HttpCode(200) @Post('payments/paystation/ipn')
  async paystationIpn(@Body() b: Record<string, unknown> | undefined, @Query() q: Record<string, unknown>) {
    const invoice = String(b?.invoice_number ?? q?.invoice_number ?? '').trim();
    await this.orders.confirmOnlinePayment('paystation', invoice);
    return { status: 'success' };
  }
  /** Where PayStation sends the customer: ?status=Successful|Failed|Canceled&invoice_number=…&trx_id=… The customer always lands on a page, never on an error. */
  @Get('payments/paystation/return')
  async paystationReturn(@Query() q: Record<string, unknown>, @Res() res: Response) {
    const paymentId = typeof q.invoice_number === 'string' ? q.invoice_number.trim() : '';
    const status = typeof q.status === 'string' ? q.status.trim() : '';
    if (!paymentId) return res.redirect(303, `${config.STOREFRONT_URL}/track-order`);
    try { await this.orders.confirmOnlinePayment('paystation', paymentId, undefined, status); } catch (e) { this.log.warn(`PayStation return for payment ${paymentId.slice(0, 40)}: ${(e as Error).message}`); }
    const p = await this.db.payment.findFirst({ where: { id: paymentId, provider: 'paystation' }, select: { order: { select: { number: true, paymentStatus: true } } } });
    if (!p) return res.redirect(303, `${config.STOREFRONT_URL}/track-order`);
    const s = p.order.paymentStatus; const word = s === 'PAID' ? 'success' : s !== 'FAILED' ? 'pending' : /^cancell?ed$/i.test(status) ? 'cancelled' : 'failed';
    res.redirect(303, `${config.STOREFRONT_URL}/order/${orderNumber(p.order.number)}?payment=${word}`);
  }
}
