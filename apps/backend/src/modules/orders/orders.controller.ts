import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { checkoutSchema, incompleteCheckoutSchema, trackOrderSchema, type CheckoutInput, type IncompleteCheckoutInput, type SessionUserDTO } from '@roopelle/shared';
import type { Response } from 'express';
import { CurrentUser, RateLimit, RequireAuth, SkipOriginCheck, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { config } from '../../config.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { IncompleteOrdersService } from '../drop/incomplete-orders.service.js';
import { OrdersService, orderDto, orderInclude, orderNumber } from './orders.service.js';
import { paymentCatalogue } from './payments.js';

@Controller()
export class OrdersController {
  constructor(private readonly orders: OrdersService, private readonly incomplete: IncompleteOrdersService, private readonly db: PrismaService) {}
  @Get('checkout/payment-methods') methods() { return paymentCatalogue(); }
  @RateLimit(20, 600) @Post('checkout') place(@ZBody(checkoutSchema) b: CheckoutInput, @Req() req: AppRequest) { return this.orders.place(req, b); }
  /** Autosave from the checkout page. The limit is per IP address and many mobile customers share one, so it is generous. */
  @RateLimit(120, 600) @HttpCode(200) @Post('checkout/incomplete') saveIncomplete(@ZBody(incompleteCheckoutSchema) b: IncompleteCheckoutInput, @Req() req: AppRequest) { return this.incomplete.capture(req, b); }
  @RateLimit(60, 600) @Get('orders/:number') view(@Param('number') n: string, @Query('token') token: string | undefined, @Req() req: AppRequest) { return this.orders.view(n, req, typeof token === 'string' ? token : undefined); }
  @RateLimit(15, 600) @HttpCode(200) @Post('orders/track') track(@ZBody(trackOrderSchema) b: { orderNumber: string; email?: string; phone?: string }) { return this.orders.track(b.orderNumber, b.email, b.phone); }
  @RequireAuth() @Get('account/orders') async mine(@CurrentUser() u: SessionUserDTO) {
    const rows = await this.db.order.findMany({ where: { userId: u.id }, orderBy: { placedAt: 'desc' }, take: 100, include: orderInclude });
    return rows.map(orderDto);
  }
  @RequireAuth() @HttpCode(200) @Post('account/orders/:number/cancel') cancel(@Param('number') n: string, @CurrentUser() u: SessionUserDTO) { return this.orders.cancelOwn(n, u.id); }

  @SkipOriginCheck() @HttpCode(200) @Post('payments/sslcommerz/ipn')
  async ipn(@Body() b: Record<string, string>) { await this.orders.confirmOnlinePayment(String(b.tran_id), b.val_id, b.status); return { ok: true }; }
  @SkipOriginCheck() @Post('payments/sslcommerz/return')
  async ret(@Body() b: Record<string, string>, @Res() res: Response) {
    const o = await this.orders.confirmOnlinePayment(String(b.tran_id), b.val_id, b.status);
    const fresh = await this.db.order.findUniqueOrThrow({ where: { id: o.id } });
    res.redirect(303, `${config.STOREFRONT_URL}/order/${orderNumber(fresh.number)}?payment=${fresh.paymentStatus === 'PAID' ? 'success' : String(b.status).toUpperCase() === 'CANCELLED' ? 'cancelled' : 'failed'}`);
  }
}
