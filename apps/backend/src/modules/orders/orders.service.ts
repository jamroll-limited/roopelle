import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { canTransition, fromMinor, normalizeBdPhone, ORDER_TRANSITIONS, STOCK_RELEASING_STATUSES, toMinor, type CheckoutInput, type OrderStatus } from '@roopelle/shared';
import { config } from '../../config.js';
import { hashToken, newToken, type AppRequest } from '../../common/auth.js';
import { Prisma } from '../../generated/prisma/client.js';
import { escapeHtml, MailService } from '../../infra/mail.service.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { QueueService } from '../../infra/queue.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { CartService, cartInclude } from '../cart/cart.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { paymentMethods, sslcommerz } from './payments.js';

export const orderNumber = (n: number) => `RP-${n}`;
export const orderInclude = { items: true, addresses: true, payments: { select: { provider: true, status: true, amount: true, createdAt: true } }, shipments: { include: { events: { orderBy: { occurredAt: 'desc' } } } }, statusHistory: { orderBy: { createdAt: 'asc' }, select: { fromStatus: true, toStatus: true, createdAt: true } } } satisfies Prisma.OrderInclude;
type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;
const PAYMENT_WINDOW_MIN = 60;

/** Customer-facing view: no IP, user agent or access token hash. */
export function orderDto(o: OrderRow) {
  const { accessTokenHash: _a, ip: _i, userAgent: _u, stockReleased: _s, ...rest } = o;
  return { ...rest, orderNumber: orderNumber(o.number) };
}

@Injectable()
export class OrdersService implements OnModuleInit {
  private readonly log = new Logger('Orders');
  constructor(private readonly db: PrismaService, private readonly carts: CartService, private readonly aggregates: AggregateService, private readonly mail: MailService, private readonly redis: RedisService, private readonly queue: QueueService) {}

  onModuleInit() {
    this.queue.process('expire-unpaid', () => this.expireUnpaid());
    this.queue.every('expire-unpaid', 300_000);
  }

  async place(req: AppRequest, input: CheckoutInput) {
    if (!paymentMethods().some((m) => m.id === input.paymentMethod)) throw new BadRequestException('This payment method is not available');
    const found = await this.carts.find(req);
    if (!found?.items.length) throw new BadRequestException('Your cart is empty');
    const token = newToken();
    const phone = normalizeBdPhone(input.phone);
    const online = input.paymentMethod !== 'cod';

    const order = await this.db.$transaction(async (tx) => {
      // Serialise concurrent submits of the same cart: the second one finds it empty.
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Cart" WHERE id = ${found.id} FOR UPDATE`);
      const row = await tx.cart.findUnique({ where: { id: found.id }, include: cartInclude });
      if (!row?.items.length) throw new ConflictException('This order has already been placed');
      if (row.couponCode) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Coupon" WHERE code = ${row.couponCode} FOR UPDATE`);
      // Lock stock rows in a stable order so concurrent checkouts cannot deadlock or oversell.
      const ids = row.items.map((i) => i.variantId).sort();
      await tx.$queryRaw(Prisma.sql`SELECT "variantId" FROM "Inventory" WHERE "variantId" IN (${Prisma.join(ids)}) ORDER BY "variantId" FOR UPDATE`);
      const cart = await tx.cart.findUniqueOrThrow({ where: { id: found.id }, include: cartInclude });

      const q = await this.carts.quote({ ...cart, district: input.shippingAddress.district, shippingMethodId: input.shippingMethodId, packagingOptionId: input.packagingOptionId ?? cart.packagingOptionId }, { userId: req.user?.id, email: input.email, phone }, tx);
      if (q.issues.length) throw new ConflictException({ message: 'Some items in your cart changed', errors: q.issues.map((message) => ({ path: 'cart', message })) });
      if (q.coupon && !q.coupon.ok) throw new ConflictException(q.coupon.error);
      const method = q.options.find((o) => o.id === input.shippingMethodId);
      if (!method) throw new BadRequestException('This delivery method is not available for your district');
      if (!online && !method.codAllowed) throw new BadRequestException('Cash on delivery is not available for this delivery method');
      if (input.packagingOptionId && q.packaging?.id !== input.packagingOptionId) throw new ConflictException('This packaging is no longer available. Please choose another.');
      if (input.expectedTotal && toMinor(input.expectedTotal) !== q.total) throw new ConflictException('Prices have changed. Please review your order total.');

      const addr = (a: NonNullable<CheckoutInput['billingAddress']>, type: 'SHIPPING' | 'BILLING') => ({ type, fullName: a.fullName, phone: normalizeBdPhone(a.phone), line1: a.line1, line2: a.line2, area: a.area, city: a.city, district: a.district, postcode: a.postcode, country: a.country });
      const status: OrderStatus = online ? 'AWAITING_PAYMENT' : 'PENDING';
      const created = await tx.order.create({
        data: {
          userId: req.user?.id, email: input.email, phone, status, paymentStatus: online ? 'PENDING' : 'UNPAID', paymentMethod: input.paymentMethod,
          subtotal: fromMinor(q.subtotal), discountTotal: fromMinor(q.discount), shippingTotal: fromMinor(method.costMinor), grandTotal: fromMinor(q.total),
          couponCode: q.coupon?.ok ? q.coupon.code : null, shippingMethodId: method.id, shippingMethodName: method.name, customerNote: input.customerNote,
          packagingName: q.packaging?.name, packagingTotal: fromMinor(q.packaging?.costMinor ?? 0), termsAcceptedAt: new Date(),
          accessTokenHash: hashToken(token), ip: req.ip, userAgent: req.headers['user-agent']?.slice(0, 300),
          items: { create: q.lines.map(({ item, unit, regular, line }) => ({ productId: item.variant.productId, variantId: item.variantId, sku: item.variant.sku, productName: item.variant.product.name, variantName: item.variant.name, attributes: Object.fromEntries(item.variant.attributes.map((a) => [a.attribute.name, a.value.value])), imageUrl: (item.variant.image ?? item.variant.product.images[0])?.url, unitPrice: fromMinor(unit), regularPrice: fromMinor(regular), quantity: item.quantity, lineTotal: fromMinor(line) })) },
          addresses: { create: [addr(input.shippingAddress, 'SHIPPING'), addr(input.billingSameAsShipping ? input.shippingAddress : input.billingAddress!, 'BILLING')] },
          payments: { create: { provider: input.paymentMethod, status: online ? 'PENDING' : 'UNPAID', amount: fromMinor(q.total) } },
          statusHistory: { create: { toStatus: status } },
        },
        include: orderInclude,
      });
      for (const l of q.lines) await this.moveStock(tx, l.item.variantId, -l.item.quantity, 'ORDER_PLACED', created.id);
      for (const l of q.lines) await tx.product.update({ where: { id: l.item.variant.productId }, data: { salesCount: { increment: l.item.quantity } } });
      if (q.coupon?.ok) {
        await tx.coupon.update({ where: { id: q.coupon.couponId }, data: { usedCount: { increment: 1 } } });
        await tx.couponUsage.create({ data: { couponId: q.coupon.couponId, orderId: created.id, userId: req.user?.id, email: input.email, phone, discount: fromMinor(q.discount) } });
      }
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({ where: { id: cart.id }, data: { couponCode: null, shippingMethodId: null, packagingOptionId: null } });
      if (input.saveAddress && req.user) await tx.address.create({ data: { ...addr(input.shippingAddress, 'SHIPPING'), type: undefined, userId: req.user.id } as Prisma.AddressUncheckedCreateInput });
      return created;
    }, { timeout: 30_000 });

    await this.afterStockChange(order.items.map((i) => i.productId));
    if (input.marketingConsent && input.email) { const name = input.shippingAddress.fullName; await this.db.newsletterSubscription.upsert({ where: { email: input.email }, create: { email: input.email, name, source: 'checkout' }, update: { name, isActive: true, unsubscribedAt: null } }); }
    let redirectUrl: string | null = null;
    if (online) redirectUrl = await this.startPayment(order.id);
    else await this.sendOrderEmail(order, 'placed');
    if (config.ADMIN_NOTIFY_EMAIL) await this.mail.send(config.ADMIN_NOTIFY_EMAIL, `New order ${orderNumber(order.number)}`, `<p>Total ৳${order.grandTotal.toFixed(2)} (${order.paymentMethod})</p>`, `admin-order-${order.id}`);
    return { orderNumber: orderNumber(order.number), accessToken: token, grandTotal: order.grandTotal.toFixed(2), redirectUrl };
  }

  private async startPayment(orderId: string) {
    const order = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true, addresses: true, payments: true } });
    const payment = order.payments[0];
    try {
      const r = await sslcommerz.init(order, payment.id, order.items.map((i) => i.productName).join(', '));
      await this.db.payment.update({ where: { id: payment.id }, data: { providerRef: r.sessionKey, transactions: { create: { type: 'INIT', status: 'SUCCESS', amount: payment.amount } } } });
      return r.url;
    } catch (e) {
      await this.transition(orderId, 'FAILED', null, 'Payment could not be started');
      throw e;
    }
  }

  /** Called from return URL and IPN. Idempotent. Marks paid only after provider validation of amount + currency + transaction. */
  async confirmOnlinePayment(paymentId: string, valId: string | undefined) {
    const payment = await this.db.payment.findFirst({ where: { id: paymentId, provider: 'sslcommerz' }, include: { order: true } });
    if (!payment || !sslcommerz.enabled()) throw new NotFoundException();
    if (payment.status === 'PAID' || !valId) return payment.order;
    const v = await sslcommerz.validate(valId);
    const ok = v.valid && v.transactionId === payment.id && v.currency === payment.currency && v.amountMinor === toMinor(payment.amount);
    await this.db.paymentTransaction.create({ data: { paymentId, type: 'VALIDATE', status: ok ? 'VALID' : 'REJECTED', amount: fromMinor(v.amountMinor), payload: v.raw as Prisma.InputJsonObject } });
    if (!ok) return payment.order;
    const won = await this.db.payment.updateMany({ where: { id: paymentId, status: { not: 'PAID' } }, data: { status: 'PAID' } });
    if (!won.count) return payment.order;
    await this.db.order.update({ where: { id: payment.orderId }, data: { paymentStatus: 'PAID' } });
    if (payment.order.status === 'AWAITING_PAYMENT') await this.transition(payment.orderId, 'PROCESSING', null, 'Payment confirmed');
    else await this.db.orderNote.create({ data: { orderId: payment.orderId, body: `Payment received while order was ${payment.order.status}. Refund or review required.` } });
    return payment.order;
  }

  async moveStock(tx: Tx, variantId: string, delta: number, reason: 'ORDER_PLACED' | 'ORDER_CANCELLED' | 'ADJUSTMENT' | 'IMPORT' | 'RETURN' | 'INITIAL', referenceId?: string, actorId?: string, note?: string) {
    const inv = await tx.inventory.findUnique({ where: { variantId } });
    if (!inv || (!inv.trackInventory && reason.startsWith('ORDER'))) return;
    const r = await tx.inventory.updateMany({ where: { variantId, ...(delta < 0 && !inv.allowBackorder ? { quantity: { gte: -delta } } : {}) }, data: { quantity: { increment: delta } } });
    if (!r.count) throw new ConflictException('Not enough stock');
    const after = await tx.inventory.findUniqueOrThrow({ where: { variantId } });
    await tx.inventory.update({ where: { variantId }, data: { stockStatus: after.quantity > 0 || !after.trackInventory ? 'IN_STOCK' : after.allowBackorder ? 'ON_BACKORDER' : 'OUT_OF_STOCK' } });
    await tx.inventoryMovement.create({ data: { variantId, delta, quantityAfter: after.quantity, reason, referenceType: referenceId ? 'order' : null, referenceId, actorId, note } });
  }

  private async afterStockChange(productIds: (string | null)[]) {
    for (const id of new Set(productIds.filter((x): x is string => !!x))) await this.aggregates.refreshProduct(id);
    await this.redis.invalidate('products');
  }

  async transition(orderId: string, to: OrderStatus, actorId: string | null, note?: string, notify = true) {
    const order = await this.db.order.findUnique({ where: { id: orderId }, include: orderInclude });
    if (!order) throw new NotFoundException('Order not found');
    if (!canTransition(order.status, to)) throw new BadRequestException(`Cannot change order from ${order.status} to ${to}. Allowed: ${ORDER_TRANSITIONS[order.status].join(', ') || 'none'}`);
    if (order.status === 'AWAITING_PAYMENT' && to === 'PROCESSING' && order.paymentStatus !== 'PAID') throw new BadRequestException('This order has not been paid');
    if (to === 'REFUNDED' && order.paymentStatus !== 'PAID') throw new BadRequestException('Only paid orders can be refunded');
    const release = STOCK_RELEASING_STATUSES.includes(to) && !order.stockReleased;
    await this.db.$transaction(async (tx) => {
      const r = await tx.order.updateMany({ where: { id: orderId, status: order.status, stockReleased: order.stockReleased }, data: { status: to, ...(release ? { stockReleased: true } : {}), ...(to === 'CANCELLED' ? { cancelledAt: new Date() } : {}), ...(to === 'FAILED' && order.paymentStatus !== 'PAID' ? { paymentStatus: 'FAILED' } : {}), ...(to === 'REFUNDED' ? { paymentStatus: 'REFUNDED', refundedTotal: order.grandTotal } : {}), ...(to === 'DELIVERED' && order.paymentMethod === 'cod' ? { paymentStatus: 'PAID' } : {}) } });
      if (!r.count) throw new ConflictException('The order was changed by someone else. Reload and try again.');
      if (to === 'DELIVERED' && order.paymentMethod === 'cod') await tx.payment.updateMany({ where: { orderId, provider: 'cod' }, data: { status: 'PAID' } });
      if (to === 'REFUNDED') await tx.payment.updateMany({ where: { orderId, status: 'PAID' }, data: { status: 'REFUNDED' } });
      if (release) {
        for (const i of [...order.items].sort((a, b) => (a.variantId ?? '').localeCompare(b.variantId ?? ''))) {
          if (i.variantId) await this.moveStock(tx, i.variantId, i.quantity, 'ORDER_CANCELLED', orderId, actorId ?? undefined);
          if (i.productId) await tx.product.updateMany({ where: { id: i.productId }, data: { salesCount: { decrement: i.quantity } } });
        }
        const usage = await tx.couponUsage.findUnique({ where: { orderId } });
        if (usage) { await tx.couponUsage.delete({ where: { orderId } }); await tx.coupon.update({ where: { id: usage.couponId }, data: { usedCount: { decrement: 1 } } }); }
      }
      if (to === 'SHIPPED') await tx.shipment.updateMany({ where: { orderId, status: 'PENDING' }, data: { status: 'IN_TRANSIT', shippedAt: new Date() } });
      if (to === 'DELIVERED') await tx.shipment.updateMany({ where: { orderId, status: { in: ['PENDING', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'] } }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
      await tx.orderStatusHistory.create({ data: { orderId, fromStatus: order.status, toStatus: to, note, actorId } });
    });
    if (release) await this.afterStockChange(order.items.map((i) => i.productId));
    const fresh = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: orderInclude });
    if (notify) await this.sendOrderEmail(fresh, to.toLowerCase());
    return fresh;
  }

  async expireUnpaid() {
    const stale = await this.db.order.findMany({ where: { status: 'AWAITING_PAYMENT', paymentStatus: { not: 'PAID' }, placedAt: { lt: new Date(Date.now() - PAYMENT_WINDOW_MIN * 60_000) } }, select: { id: true } });
    for (const o of stale) await this.transition(o.id, 'CANCELLED', null, 'Payment window expired').catch((e: Error) => this.log.warn(e.message));
  }

  private async sendOrderEmail(o: OrderRow, event: string) {
    if (!o.email) return; // guests may order with a phone number only
    const n = orderNumber(o.number);
    const text: Record<string, string> = { placed: 'We have received your order.', processing: 'Your payment is confirmed and your order is being processed.', confirmed: 'Your order is confirmed.', packed: 'Your order is packed.', shipped: 'Your order is on its way.', delivered: 'Your order was delivered.', cancelled: 'Your order was cancelled.', refunded: 'Your order was refunded.', failed: 'Your payment was not completed.' };
    const rows = o.items.map((i) => `<tr><td>${escapeHtml(i.productName)}${i.variantName ? ` (${escapeHtml(i.variantName)})` : ''} × ${i.quantity}</td><td align="right">৳${i.lineTotal.toFixed(2)}</td></tr>`).join('');
    return this.mail.send(o.email, `Order ${n}: ${text[event] ?? event}`, `<p>${text[event] ?? ''}</p><table width="100%">${rows}<tr><td>Delivery</td><td align="right">৳${o.shippingTotal.toFixed(2)}</td></tr>${o.packagingName ? `<tr><td>Packaging: ${escapeHtml(o.packagingName)}</td><td align="right">${o.packagingTotal.isZero() ? 'Free' : `৳${o.packagingTotal.toFixed(2)}`}</td></tr>` : ''}<tr><td><b>Total</b></td><td align="right"><b>৳${o.grandTotal.toFixed(2)}</b></td></tr></table>`, `order-${o.id}-${event}`);
  }

  async sendShipmentEmail(s: { id: string; orderId: string; carrier: string; trackingNumber: string | null; trackingUrl: string | null }) {
    const o = await this.db.order.findUniqueOrThrow({ where: { id: s.orderId }, select: { number: true, email: true } });
    if (!o.email) return;
    const n = orderNumber(o.number);
    await this.mail.send(o.email, `Order ${n}: tracking details`, `<p>Your order ${n} was handed to ${escapeHtml(s.carrier)}.</p>${s.trackingNumber ? `<p>Tracking number: <b>${escapeHtml(s.trackingNumber)}</b></p>` : ''}${s.trackingUrl ? `<p><a href="${escapeHtml(s.trackingUrl)}">Track your parcel</a></p>` : ''}`, `shipment-${s.id}-${hashToken(`${s.carrier}|${s.trackingNumber ?? ''}|${s.trackingUrl ?? ''}`).slice(0, 12)}`);
  }

  parseNumber(v: string) {
    const n = Number(v.replace(/^#?RP-/i, '').trim());
    return Number.isInteger(n) && n > 0 && n < 2_147_483_647 ? n : -1;
  }
  /** Owner, or holder of the random token issued at checkout. Anyone else gets 404. */
  async view(numberStr: string, req: AppRequest, token?: string) {
    const o = await this.db.order.findUnique({ where: { number: this.parseNumber(numberStr) }, include: orderInclude });
    const allowed = o && ((req.user && o.userId === req.user.id) || (token && o.accessTokenHash === hashToken(token)));
    if (!o || !allowed) throw new NotFoundException('Order not found');
    return orderDto(o);
  }
  /** Tracking reveals status only: no address, items or totals. */
  async track(numberStr: string, email?: string, phone?: string) {
    const o = await this.db.order.findUnique({ where: { number: this.parseNumber(numberStr) }, include: orderInclude });
    const match = o && ((email && o.email === email) || (phone && o.phone === normalizeBdPhone(phone)));
    if (!o || !match) throw new NotFoundException('We could not find an order with those details');
    return { orderNumber: orderNumber(o.number), status: o.status, placedAt: o.placedAt, history: o.statusHistory, shipments: o.shipments.map((s) => ({ carrier: s.carrier, trackingNumber: s.trackingNumber, trackingUrl: s.trackingUrl, status: s.status, events: s.events })) };
  }
  async cancelOwn(numberStr: string, userId: string) {
    const o = await this.db.order.findFirst({ where: { number: this.parseNumber(numberStr), userId } });
    if (!o) throw new NotFoundException();
    if (!['PENDING', 'AWAITING_PAYMENT'].includes(o.status)) throw new ForbiddenException('This order can no longer be cancelled online');
    return orderDto(await this.transition(o.id, 'CANCELLED', userId, 'Cancelled by customer'));
  }
}
