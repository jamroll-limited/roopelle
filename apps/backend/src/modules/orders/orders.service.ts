import { BadGatewayException, BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { BD_PHONE_REGEX, canTransition, fromMinor, isUnpaidOnline, normalizeBdPhone, ORDER_SMS_PURPOSE, ORDER_TRANSITIONS, toMinor, type AssignablePartnerOptionDTO, type CheckoutInput, type CustomDeliveryManDTO, type CustomDeliveryManInput, type CustomDeliveryStatus, type CustomDeliveryStatusUpdateInput, type DeliveryOutcomeInput, type DirectHandOverInput, type ManualOrderInput, type OrderConfirmInput, type OrderStatus, type PartnerKind, type SessionUserDTO } from '@roopelle/shared';
import { accountBalances, postOnlinePayment } from '../accounts/post.js';
import { config } from '../../config.js';
import { hashToken, newToken, ORDER_ACCESS_COOKIE, type AppRequest } from '../../common/auth.js';
import { Prisma } from '../../generated/prisma/client.js';
import { escapeHtml, MailService } from '../../infra/mail.service.js';
import { PrismaService, type Tx } from '../../infra/prisma.service.js';
import { QueueService } from '../../infra/queue.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { CartService, type CartRow } from '../cart/cart.service.js';
import { delivery } from '../cart/shipping.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { currentPrice } from '../catalog/pricing.js';
import { StockService } from '../stock/stock.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { CutoffService } from '../cutoff/cutoff.service.js';
import { extractAttribution, MarketingService } from '../marketing/marketing.service.js';
import { OrderSmsService } from './order-sms.service.js';
import { verifiedAdvances, verifiedTotal } from './advances.js';
import { OUTCOME_STATUSES, settleOutcome, type OutcomeStatus, type Settled } from './outcome.js';
import { closeLeadsForOrder, reopenLeadForOrder } from '../drop/leads.js';
import { postOutcome } from '../delivery/partner-ledger.js';
import { assertAssignable, assignablePartner, partnerForStation } from '../delivery/partners.js';
import { gateways, paymentMethods, paystation, type GatewayId } from './payments.js';

export const orderNumber = (n: number) => `RP-${n}`;
export const paymentCancellation = {
  expired: 'Payment window expired',
  start: 'Payment could not be started',
  FAILED: 'Payment failed (gateway: failed)',
  CANCELLED: 'Payment failed (gateway: cancelled)',
};
export const orderInclude = { items: true, addresses: true, advances: verifiedAdvances, payments: { select: { provider: true, status: true, amount: true, createdAt: true } }, shipments: { include: { events: { orderBy: { occurredAt: 'desc' } } } }, statusHistory: { orderBy: { createdAt: 'asc' }, select: { fromStatus: true, toStatus: true, createdAt: true } } } satisfies Prisma.OrderInclude;
type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;
const PAYMENT_WINDOW_MIN = 60;
/** How long PayStation is still asked about an attempt whose order has already ended, in case the money came in late. */
const LATE_PAYMENT_MIN = 180;
/** While PayStation cannot be asked, an order waits past the payment window, up to this. */
const UNCHECKED_LIMIT_MIN = 24 * 60;
const fieldError = (path: string, message: string) => new BadRequestException({ message, errors: [{ path, message }] });
/** A calendar day in Bangladesh, `offsetDays` from today, as YYYY-MM-DD. */
const dhakaDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
const money = (d: Prisma.Decimal) => toMinor(d.toFixed(2));

/** Customer-facing view: no internal costs, stock references, staff IDs, request metadata or token hash. */
export function orderDto(o: OrderRow) {
  const { accessTokenHash: _a, ip: _i, userAgent: _u, stockReleased: _s, advances: _adv, packingPartnerId: _partner, customDeliveryPartnerId: _cdPartner, customDeliveryManName: _cdName, customDeliveryManPhone: _cdPhone, customDeliveryManNote: _cdNote, customDeliveryStatus: _cdStatus, createdById: _creator, targetCreditId: _credit, items, ...rest } = o;
  return { ...rest, items: items.map(({ unitCost: _cost, batchId: _batch, ...item }) => item), orderNumber: orderNumber(o.number) };
}

const variantHitInclude = { inventory: true, product: { select: { name: true } } } satisfies Prisma.ProductVariantInclude;
/** A variant as staff see it while taking an order: current price and live stock. */
const variantHit = (v: Prisma.ProductVariantGetPayload<{ include: typeof variantHitInclude }>) => { const p = currentPrice(v); return { id: v.id, sku: v.sku, label: v.name ? `${v.product.name} – ${v.name}` : v.product.name, price: fromMinor(p.price), regularPrice: fromMinor(p.regular), onHand: v.inventory?.quantity ?? 0, trackInventory: v.inventory?.trackInventory ?? false, allowBackorder: v.inventory?.allowBackorder ?? false }; };
/** Runs inside the transaction that stores a manual order; throwing undoes the order. */
export type ManualOrderHook = (tx: Tx, order: { id: string; orderNumber: string; grandTotal: string }) => Promise<void>;

@Injectable()
export class OrdersService implements OnModuleInit {
  private readonly log = new Logger('Orders');
  constructor(private readonly db: PrismaService, private readonly carts: CartService, private readonly aggregates: AggregateService, private readonly mail: MailService, private readonly redis: RedisService, private readonly queue: QueueService, private readonly stock: StockService, private readonly customers: CustomersService, private readonly orderSms: OrderSmsService, private readonly cutoff: CutoffService, private readonly marketing: MarketingService) {}

  onModuleInit() {
    this.queue.process('expire-unpaid', () => this.expireUnpaid());
    this.queue.every('expire-unpaid', 300_000);
  }

  async place(req: AppRequest, input: CheckoutInput) {
    if (!paymentMethods().some((m) => m.id === input.paymentMethod)) throw new BadRequestException('This payment method is not available');
    const token = newToken();
    const phone = normalizeBdPhone(input.phone);
    const online = input.paymentMethod !== 'cod';

    // Read and priced before the transaction: queries inside one go out one at a time, and each waits for a hosted database's network.
    const [seen, station, known] = await Promise.all([
      this.carts.find(req),
      this.db.policeStation.findFirst({ where: { id: input.shippingAddress.policeStationId, isActive: true }, select: { id: true, district: { select: { name: true } } } }),
      req.user?.id ?? this.customers.knownByPhone(phone),
    ]);
    if (!seen?.items.length) throw new BadRequestException('Your cart is empty');
    // Checkout needs a listed (active) Police station: it fixes the district and so the delivery charge, from the same delivery rule the cart uses.
    if (!station) throw fieldError('shippingAddress.policeStationId', 'This Police station is not available. Please choose another.');
    if (station.district.name.toLowerCase() !== input.shippingAddress.district.trim().toLowerCase()) throw fieldError('shippingAddress.policeStationId', 'This Police station is not in the district you chose');
    const price = (cart: CartRow, userId: string | null | undefined, tx?: Tx) => this.carts.quote({ ...cart, district: station.district.name, policeStationId: station.id, packagingOptionId: input.packagingOptionId ?? cart.packagingOptionId }, { userId: userId ?? undefined, email: input.email, phone }, tx);
    // A coupon's usage limits only hold under its lock, so an order with one is priced inside the transaction.
    const ready = seen.couponCode ? null : await price(seen, known);

    const order = await this.db.$transaction(async (tx) => {
      // Serialise concurrent submits of the same cart: the second one finds it empty. Checkout takes no stock: Confirm does, under the stock lock.
      const cart = await this.carts.lock(tx, seen);
      if (!cart?.items.length) throw new ConflictException('This order has already been placed');
      if (cart.couponCode) await tx.$queryRaw(Prisma.sql`SELECT id FROM "Coupon" WHERE code = ${cart.couponCode} FOR UPDATE`);
      // A guest order belongs to the Customer with that phone (created without a password when there is none).
      const userId = known !== undefined ? known : await this.customers.forGuestOrder(tx, phone, input.shippingAddress.fullName);
      const q = ready && cart === seen ? ready : await price(cart, userId, tx);
      if (q.issues.length) throw new ConflictException({ message: 'Some items in your cart changed', errors: q.issues.map((message) => ({ path: 'cart', message })) });
      if (q.coupon && !q.coupon.ok) throw new ConflictException(q.coupon.error);
      const charge = q.charge;
      if (!charge) throw new BadRequestException('Delivery is not available for your district');
      if (!online && !charge.codAllowed) throw new BadRequestException('Cash on delivery is not available for this delivery zone');
      if (input.packagingOptionId && q.packaging?.id !== input.packagingOptionId) throw new ConflictException('This packaging is no longer available. Please choose another.');
      if (input.expectedTotal && toMinor(input.expectedTotal) !== q.total) throw new ConflictException('Prices have changed. Please review your order total.');

      const addr = (a: NonNullable<CheckoutInput['billingAddress']>, type: 'SHIPPING' | 'BILLING', policeStationId: string | null) => ({ type, fullName: a.fullName, phone: normalizeBdPhone(a.phone), line1: a.line1, line2: a.line2, area: a.area, city: a.city, district: a.district, postcode: a.postcode, country: a.country, policeStationId });
      const status: OrderStatus = 'PENDING'; // an unpaid online order waits here too: its payment state keeps it out of the queue
      const created = await tx.order.create({
        data: {
          userId, email: input.email, phone, status, paymentStatus: online ? 'PENDING' : 'UNPAID', paymentMethod: input.paymentMethod,
          subtotal: fromMinor(q.subtotal), discountTotal: fromMinor(q.discount), shippingTotal: fromMinor(charge.costMinor), grandTotal: fromMinor(q.total),
          couponCode: q.coupon?.ok ? q.coupon.code : null, autoDiscountName: q.auto?.name, autoDiscountTotal: q.auto ? fromMinor(q.auto.amountMinor) : undefined, shippingMethodName: charge.zoneName, customerNote: input.customerNote,
          packagingName: q.packaging?.name, packagingTotal: fromMinor(q.packaging?.costMinor ?? 0), termsAcceptedAt: new Date(),
          accessTokenHash: hashToken(token), ip: req.ip, userAgent: req.headers['user-agent']?.slice(0, 300),
          items: { create: q.lines.map(({ item, unit, regular, line }) => ({ productId: item.variant.productId, variantId: item.variantId, sku: item.variant.sku, productName: item.variant.product.name, variantName: item.variant.name, attributes: Object.fromEntries(item.variant.attributes.map((a) => [a.attribute.name, a.value.value])), imageUrl: (item.variant.image ?? item.variant.product.images[0])?.url, unitPrice: fromMinor(unit), regularPrice: fromMinor(regular), quantity: item.quantity, lineTotal: fromMinor(line) })) },
          addresses: { create: [addr(input.shippingAddress, 'SHIPPING', station.id), addr(input.billingSameAsShipping ? input.shippingAddress : input.billingAddress!, 'BILLING', input.billingSameAsShipping ? station.id : null)] },
          payments: { create: { provider: input.paymentMethod, status: online ? 'PENDING' : 'UNPAID', amount: fromMinor(q.total) } },
          statusHistory: { create: { toStatus: status } },
        },
        include: { items: true },
      });
      await this.countPlaced(tx, userId, q.lines.map((l) => ({ productId: l.item.variant.productId, quantity: l.item.quantity })));
      if (q.coupon?.ok) {
        await tx.coupon.update({ where: { id: q.coupon.couponId }, data: { usedCount: { increment: 1 } } });
        await tx.couponUsage.create({ data: { couponId: q.coupon.couponId, orderId: created.id, userId, email: input.email, phone, discount: fromMinor(q.couponMinor) } });
      }
      await closeLeadsForOrder(tx, { orderId: created.id, cartId: cart.id, phone });
      // Empties the cart in one statement.
      await tx.$executeRaw`WITH gone AS (DELETE FROM "CartItem" WHERE "cartId" = ${cart.id}) UPDATE "Cart" SET "couponCode" = NULL, "policeStationId" = NULL, "packagingOptionId" = NULL, "updatedAt" = now() WHERE id = ${cart.id}`;
      if (input.saveAddress && req.user) await tx.address.create({ data: { ...addr(input.shippingAddress, 'SHIPPING', station.id), type: undefined, userId: req.user.id } as Prisma.AddressUncheckedCreateInput });
      return created;
    }, { timeout: 30_000 });

    // Stock did not change, so there is nothing to refresh.
    if (input.marketingConsent && input.email) { const name = input.shippingAddress.fullName; await this.db.newsletterSubscription.upsert({ where: { email: input.email }, create: { email: input.email, name, source: 'checkout' }, update: { name, isActive: true, unsubscribedAt: null } }); }
    const attribution = extractAttribution(req, input.tracking);
    let redirectUrl: string | null = null;
    if (online) {
      await this.marketing.stashOrderAttribution(order.id, attribution);
      redirectUrl = await this.startPayment(order.id);
    } else {
      await this.sendOrderEmail(order, 'placed');
      // Not awaited: the SMS gateway may take up to 10 seconds, and the order is already saved. `send` never throws and logs a failure for staff to resend.
      void this.orderSms.send(order.id, 'placed');
      void this.marketing.trackPurchase({
        id: order.id,
        orderNumber: orderNumber(order.number),
        email: order.email,
        phone: order.phone,
        userId: order.userId,
        grandTotal: order.grandTotal.toFixed(2),
        shippingTotal: order.shippingTotal.toFixed(2),
        discountTotal: order.discountTotal.toFixed(2),
        couponCode: order.couponCode,
        paymentMethod: order.paymentMethod,
        shippingAddress: { fullName: input.shippingAddress.fullName, phone: input.shippingAddress.phone, district: input.shippingAddress.district, area: input.shippingAddress.area },
        items: order.items.map((i) => ({ productId: i.productId, variantId: i.variantId, sku: i.sku, productName: i.productName, variantName: i.variantName, unitPrice: i.unitPrice.toFixed(2), quantity: i.quantity })),
      }, attribution);
    }
    if (config.ADMIN_NOTIFY_EMAIL) await this.mail.send(config.ADMIN_NOTIFY_EMAIL, `New order ${orderNumber(order.number)}`, `<p>Total ৳${order.grandTotal.toFixed(2)} (${order.paymentMethod})</p>`, `admin-order-${order.id}`);
    return { orderNumber: orderNumber(order.number), accessToken: token, grandTotal: order.grandTotal.toFixed(2), redirectUrl };
  }

  /** What storing a new order counts, whoever entered it: the Customer's Placed count and each product's sales count. No stock is taken: Confirm does that. */
  private async countPlaced(tx: Tx, userId: string | null, lines: { productId: string; quantity: number }[]) {
    await this.customers.record(tx, userId, 'PLACED');
    const sold = new Map<string, number>(); for (const l of lines) sold.set(l.productId, (sold.get(l.productId) ?? 0) + l.quantity);
    // One statement for all products.
    if (sold.size) await tx.$executeRaw(Prisma.sql`UPDATE "Product" p SET "salesCount" = p."salesCount" + s.n, "updatedAt" = now() FROM (VALUES ${Prisma.join([...sold].map(([id, n]) => Prisma.sql`(${id}, ${n}::int)`))}) AS s(id, n) WHERE p.id = s.id`);
  }

  /** Variants staff can add to a manual order: matched on SKU, variant name or product name, with the current price and live stock. */
  async variants(q: string | undefined) {
    const rows = await this.db.productVariant.findMany({
      where: { isActive: true, product: { status: 'ACTIVE', deletedAt: null }, ...(q ? { OR: [{ sku: { contains: q, mode: 'insensitive' } }, { name: { contains: q, mode: 'insensitive' } }, { product: { name: { contains: q, mode: 'insensitive' } } }] } : {}) },
      orderBy: [{ product: { name: 'asc' } }, { sku: 'asc' }], take: 20,
      include: variantHitInclude,
    });
    return rows.map(variantHit);
  }
  /** The same view for known variants; one that is no longer for sale is left out. */
  async variantsById(ids: string[]) {
    return (await this.db.productVariant.findMany({ where: { id: { in: ids }, isActive: true, product: { status: 'ACTIVE', deletedAt: null } }, include: variantHitInclude })).map(variantHit);
  }

  /** The delivery charge checkout would give this Police station for an items total (after discount): the same `delivery()` rule. Null when no Zone covers it. */
  async deliveryCharge(policeStationId: string, subtotal: string) {
    const station = await this.db.policeStation.findFirst({ where: { id: policeStationId, isActive: true }, select: { id: true, district: { select: { name: true } } } });
    if (!station) throw fieldError('policeStationId', 'This Police station is not available. Please choose another.');
    const { charge } = await delivery(this.db, { district: station.district.name, policeStationId: station.id }, toMinor(subtotal));
    return { deliveryCharge: charge ? fromMinor(charge.costMinor) : null, zoneName: charge?.zoneName ?? null };
  }

  /**
   * An order taken by phone or Facebook, entered by staff. Stored like a checkout order (Pending, cash on delivery, nothing taken from stock,
   * counted for the Customer and the products), with its source and the creating Employee, who gets the Target credit. The Customer is the one
   * with this phone, created from the name when there is none; the address is remembered for next time. The delivery charge is the Police
   * station's unless staff set one. `within` runs in the same transaction, for a caller that must record the new order or refuse it.
   */
  async createManual(actorId: string, b: ManualOrderInput, within?: ManualOrderHook) {
    const created = await this.db.$transaction(async (tx) => {
      const station = await tx.policeStation.findFirst({ where: { id: b.policeStationId, isActive: true }, select: { id: true, district: { select: { name: true } } } });
      if (!station) throw fieldError('policeStationId', 'This Police station is not available. Please choose another.');
      const district = station.district.name;

      const qty = new Map<string, number>();
      for (const i of b.items) qty.set(i.variantId, (qty.get(i.variantId) ?? 0) + i.quantity);
      const found = new Map((await tx.productVariant.findMany({ where: { id: { in: [...qty.keys()] }, isActive: true, product: { status: 'ACTIVE', deletedAt: null } }, include: { image: true, attributes: { include: { attribute: true, value: true } }, product: { include: { images: { orderBy: { position: 'asc' }, take: 1 } } } } })).map((v) => [v.id, v]));
      if (found.size !== qty.size) throw fieldError('items', 'An item is no longer available. Remove it and try again.');
      const lines = [...qty].map(([id, quantity]) => { const v = found.get(id)!; const p = currentPrice(v); return { v, quantity, unit: p.price, regular: p.regular, line: p.price * quantity }; });

      const subtotal = lines.reduce((s, l) => s + l.line, 0);
      const discount = toMinor(b.discount);
      if (discount > subtotal) throw fieldError('discount', 'The discount cannot be more than the items total');
      const { charge } = await delivery(tx, { district, policeStationId: station.id }, subtotal - discount);
      if (charge && !charge.codAllowed) throw fieldError('policeStationId', 'Cash on delivery is not available for this delivery zone');
      const shipping = b.deliveryCharge === undefined ? charge?.costMinor : toMinor(b.deliveryCharge);
      if (shipping === undefined) throw fieldError('deliveryCharge', 'Delivery is not priced for this Police station. Enter a delivery charge.');
      const total = subtotal - discount + shipping;

      const userId = b.customerId ? await this.customers.forChosenCustomer(tx, b.customerId, b.phone) : await this.customers.forGuestOrder(tx, b.phone, b.name);
      if (!userId) throw new ConflictException('Several customers share this phone number. Resolve the duplicates under Customers first.');
      const phone = normalizeBdPhone(b.phone);
      const address = (type: 'SHIPPING' | 'BILLING') => ({ type, fullName: b.name, phone, line1: b.line1, area: b.area, district, policeStationId: station.id });
      const order = await tx.order.create({
        data: {
          userId, phone, email: b.email, customerNote: b.customerNote, status: 'PENDING', paymentStatus: 'UNPAID', paymentMethod: 'cod', source: b.source, createdById: actorId,
          subtotal: fromMinor(subtotal), discountTotal: fromMinor(discount), shippingTotal: fromMinor(shipping), grandTotal: fromMinor(total), shippingMethodName: charge?.zoneName,
          items: { create: lines.map(({ v, quantity, unit, regular, line }) => ({ productId: v.productId, variantId: v.id, sku: v.sku, productName: v.product.name, variantName: v.name, attributes: Object.fromEntries(v.attributes.map((a) => [a.attribute.name, a.value.value])), imageUrl: (v.image ?? v.product.images[0])?.url, unitPrice: fromMinor(unit), regularPrice: fromMinor(regular), quantity, lineTotal: fromMinor(line) })) },
          addresses: { create: [address('SHIPPING'), address('BILLING')] },
          payments: { create: { provider: 'cod', status: 'UNPAID', amount: fromMinor(total) } },
          statusHistory: { create: { toStatus: 'PENDING', actorId } },
        },
        select: { id: true, number: true, grandTotal: true },
      });
      await this.customers.rememberAddress(tx, userId, { fullName: b.name, phone, line1: b.line1, area: b.area, district, policeStationId: station.id });
      await this.countPlaced(tx, userId, lines.map((l) => ({ productId: l.v.productId, quantity: l.quantity })));
      const made = { id: order.id, orderNumber: orderNumber(order.number), grandTotal: order.grandTotal.toFixed(2) };
      await within?.(tx, made);
      return made;
    }, { timeout: 30_000 });
    await this.orderSms.send(created.id, 'placed');
    return created;
  }

  /**
   * Saves a manual order as Pending. With `confirm`, Confirm runs right after; short stock leaves the saved order Pending and lists the short lines.
   * Entering an order is never locked: while the daily cutoff locks Confirm, the order is saved as Pending and `confirmLocked` says why.
   */
  async enterManual(user: SessionUserDTO, b: ManualOrderInput, log: (action: string, orderId: string, after: object) => Promise<unknown>, within?: ManualOrderHook) {
    const actorId = user.id;
    const o = await this.createManual(actorId, b, within);
    await log('order.create', o.id, { source: b.source, orderNumber: o.orderNumber, grandTotal: o.grandTotal });
    if (!b.confirm) return { ...o, status: 'PENDING' };
    try {
      const c = await this.confirm(o.id, actorId, {}, true, user);
      await log('order.confirm', o.id, { status: c.status, invoiceNumber: c.invoiceNumber, deliveryDate: c.deliveryDate, grandTotal: c.grandTotal, edited: false });
      return { ...o, status: c.status, invoiceNumber: c.invoiceNumber };
    } catch (e) {
      if (e instanceof HttpException && e.getStatus() === 423) return { ...o, status: 'PENDING', confirmLocked: e.message };
      if (!(e instanceof ConflictException)) throw e;
      const body = e.getResponse() as { message: string };
      throw new ConflictException({ ...body, message: `${o.orderNumber} is saved as Pending. ${body.message}`, saved: { id: o.id, orderNumber: o.orderNumber } });
    }
  }

  private async startPayment(orderId: string) {
    const order = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true, addresses: true, payments: true } });
    const payment = order.payments[0];
    try {
      const r = await gateways[payment.provider as GatewayId].init(order, payment.id, order.items.map((i) => i.productName).join(', '));
      await this.db.payment.update({ where: { id: payment.id }, data: { providerRef: r.sessionKey, transactions: { create: { type: 'INIT', status: 'SUCCESS', amount: payment.amount } } } });
      return r.url;
    } catch (e) {
      this.log.warn(`Payment for ${orderNumber(order.number)} not started: ${String((e as Error).cause ?? (e as Error).message)}`);
      await this.failPayment(orderId, paymentCancellation.start);
      throw e instanceof HttpException ? e : new BadGatewayException('Online payment is temporarily unavailable');
    }
  }

  /**
   * Called from return URL and IPN. Idempotent. Marks paid only after provider validation of amount + currency + transaction, which is what
   * lets the order into the Pending queue. A failed or cancelled attempt ends the unpaid order instead (forging that only cancels an unpaid order).
   */
  async confirmOnlinePayment(provider: GatewayId, paymentId: string, valId?: string, gatewayStatus?: string) {
    const payment = await this.db.payment.findFirst({ where: { id: paymentId, provider }, include: { order: true } });
    if (!payment || !gateways[provider].enabled()) throw new NotFoundException();
    if (payment.status === 'PAID') return payment.order;
    const ended = async () => {
      const s = String(gatewayStatus ?? '').toUpperCase().replace('CANCELED', 'CANCELLED');
      if ((s === 'FAILED' || s === 'CANCELLED') && isUnpaidOnline(payment.order)) await this.failPayment(payment.orderId, paymentCancellation[s]);
      return payment.order;
    };
    // PayStation is asked by our own invoice number, so also when the callback says the payment failed.
    if (provider === 'sslcommerz' && !valId) return ended();
    const v = provider === 'paystation' ? await paystation.validate(payment.id) : await gateways.sslcommerz.validate(valId!);
    if (provider === 'paystation' && !v.valid) return ended();
    const ok = v.valid && v.transactionId === payment.id && v.currency === payment.currency && v.amountMinor === toMinor(payment.amount);
    await this.db.paymentTransaction.create({ data: { paymentId, type: 'VALIDATE', status: ok ? 'VALID' : 'REJECTED', amount: fromMinor(v.amountMinor), payload: v.raw as Prisma.InputJsonObject } });
    if (!ok) return payment.order;
    const notify = await this.db.$transaction(async (tx) => {
      // A cancellation can win while the gateway validates. Lock in the same order as move(): order, then payment.
      const orderId = payment.orderId;
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`);
      const won = await tx.payment.updateMany({ where: { id: paymentId, status: { not: 'PAID' } }, data: { status: 'PAID' } });
      if (!won.count) return false;
      const order = await tx.order.update({ where: { id: orderId }, data: { paymentStatus: 'PAID' }, select: { status: true, number: true } });
      // The money came in even when the order was cancelled meanwhile; giving it back is a Refund.
      const label = gateways[provider].label;
      const channel = typeof v.raw.card_type === 'string' && v.raw.card_type ? ` (${v.raw.card_type})` : '';
      await postOnlinePayment(tx, { paymentId, orderNumber: orderNumber(order.number), amount: v.amountMinor, storeAmount: v.raw.store_amount, note: `${label}${channel}` });
      if (order.status !== 'PENDING') {
        await tx.orderNote.create({ data: { orderId, body: `Payment received while order was ${order.status}. Refund or review required.` } });
        return false;
      }
      await tx.orderLog.create({ data: { orderId, actorId: null, field: 'paymentStatus', fromValue: payment.order.paymentStatus, toValue: 'PAID', note: 'Payment confirmed' } });
      return true;
    });
    await this.redis.invalidate('dashboard');
    if (notify) {
      const paidOrder = await this.db.order.findUniqueOrThrow({ where: { id: payment.orderId }, include: orderInclude });
      await this.sendOrderEmail(paidOrder, 'paid');
      await this.orderSms.send(payment.orderId, 'placed');
      const attr = await this.marketing.popOrderAttribution(payment.orderId);
      const ship = paidOrder.addresses.find((a) => a.type === 'SHIPPING');
      void this.marketing.trackPurchase({
        id: paidOrder.id,
        orderNumber: orderNumber(paidOrder.number),
        email: paidOrder.email,
        phone: paidOrder.phone,
        userId: paidOrder.userId,
        grandTotal: paidOrder.grandTotal.toFixed(2),
        shippingTotal: paidOrder.shippingTotal.toFixed(2),
        discountTotal: paidOrder.discountTotal.toFixed(2),
        couponCode: paidOrder.couponCode,
        paymentMethod: paidOrder.paymentMethod,
        shippingAddress: ship ? { fullName: ship.fullName, phone: ship.phone, district: ship.district, area: ship.area } : null,
        items: paidOrder.items.map((i) => ({ productId: i.productId, variantId: i.variantId, sku: i.sku, productName: i.productName, variantName: i.variantName, unitPrice: i.unitPrice.toFixed(2), quantity: i.quantity })),
      }, attr);
    }
    return payment.order;
  }

  /** A payment that failed or could not start: the unpaid order is Cancelled with that reason. No stock was taken for it, so none is given back. */
  private async failPayment(orderId: string, note: string) {
    try {
      await this.sendOrderEmail(await this.change(orderId, 'CANCELLED', null, note, false, { onlyUnpaid: true }), 'payment_failed');
      await this.redis.invalidate('dashboard');
    } catch (e) { this.log.warn((e as Error).message); }
  }

  private async afterStockChange(productIds: (string | null)[]) {
    for (const id of new Set(productIds.filter((x): x is string => !!x))) await this.aggregates.refreshProduct(id);
    await this.redis.invalidate('products');
  }

  /** Whether this status change is allowed; the one place that says so. */
  private assertMove(order: OrderRow, to: OrderStatus) {
    // The gateway (or the customer) ends an unpaid online order that never reached the queue: the one move the table does not list. Staff cannot ask for it.
    if (to === 'CANCELLED' && isUnpaidOnline(order)) return;
    if (!canTransition(order.status, to)) throw new BadRequestException(`Cannot change order from ${order.status} to ${to}. Allowed: ${ORDER_TRANSITIONS[order.status].join(', ') || 'none'}`);
    if ((to === 'CONFIRMED' || to === 'REJECTED') && isUnpaidOnline(order)) throw new BadRequestException('This order has not been paid');
  }

  /** What an order holds in stock now, per variant: Sale movements net of Cancel movements. An order placed before Confirm took stock holds it from checkout. */
  private async heldStock(tx: Tx, orderId: string) {
    const rows = await tx.stockMovement.groupBy({ by: ['variantId'], where: { referenceType: 'order', referenceId: orderId, kind: { in: ['SALE', 'CANCEL'] } }, _sum: { quantity: true } });
    const held = new Map<string, number>();
    for (const r of rows) if ((r._sum.quantity ?? 0) < 0) held.set(r.variantId, -(r._sum.quantity ?? 0));
    return held;
  }

  /**
   * The one writer of an order's status: guarded against a concurrent change, with its side effects (customer counts,
   * payments, stock given back, shipments), the customer-facing history row and the staff Order log row. `extra` is
   * written in the same update. `kept` is what the Customer is charged for what they kept (a delivery outcome); without it the order total counts.
   * Returns whether stock was released.
   */
  private async move(tx: Tx, order: OrderRow, to: OrderStatus, actorId: string | null, note: string | undefined, extra: Prisma.OrderUncheckedUpdateManyInput = {}, kept?: string) {
    const orderId = order.id;
    const closing = to === 'CANCELLED' || to === 'REJECTED';
    const release = closing && !order.stockReleased;
    const endsUnpaid = closing && isUnpaidOnline(order);
    const paid = order.paymentMethod === 'cod' && (to === 'DELIVERED' || to === 'PARTIAL_DELIVERY');
    const r = await tx.order.updateMany({ where: { id: orderId, status: order.status, paymentStatus: order.paymentStatus, stockReleased: order.stockReleased }, data: { status: to, ...(release ? { stockReleased: true } : {}), ...(closing ? { cancelledAt: new Date() } : {}), ...(endsUnpaid ? { paymentStatus: 'FAILED' } : {}), ...(paid ? { paymentStatus: 'PAID' } : {}), ...extra } });
    if (!r.count) throw new ConflictException('The order was changed by someone else. Reload and try again.');
    const outcome = this.customers.orderOutcome(to);
    if (outcome) await this.customers.record(tx, order.userId, outcome, kept ?? order.grandTotal);
    if (paid) await tx.payment.updateMany({ where: { orderId, provider: 'cod' }, data: { status: 'PAID', ...(kept ? { amount: kept } : {}) } });
    if (endsUnpaid) await tx.payment.updateMany({ where: { orderId, status: { in: ['UNPAID', 'PENDING'] } }, data: { status: 'FAILED' } });
    if (release) {
      for (const i of [...order.items].sort((a, b) => (a.variantId ?? '').localeCompare(b.variantId ?? ''))) {
        if (i.variantId) await this.stock.restore(tx, { variantId: i.variantId, orderId, actorId });
        if (i.productId) await tx.product.updateMany({ where: { id: i.productId }, data: { salesCount: { decrement: i.quantity } } });
      }
      const usage = await tx.couponUsage.findUnique({ where: { orderId } });
      if (usage) { await tx.couponUsage.delete({ where: { orderId } }); await tx.coupon.update({ where: { id: usage.couponId }, data: { usedCount: { decrement: 1 } } }); }
    }
    if (to === 'HANDED_OVER') await tx.shipment.updateMany({ where: { orderId, status: 'PENDING' }, data: { status: 'IN_TRANSIT', shippedAt: new Date() } });
    if (to === 'DELIVERED' || to === 'PARTIAL_DELIVERY') await tx.shipment.updateMany({ where: { orderId, status: { in: ['PENDING', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'] } }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
    await tx.orderStatusHistory.create({ data: { orderId, fromStatus: order.status, toStatus: to, note, actorId } });
    await tx.orderLog.create({ data: { orderId, actorId, field: 'status', fromValue: order.status, toValue: to, note } });
    return release;
  }

  /** Single and bulk staff actions share this gate, the daily cutoff included. Pathao (no staff actor) settles from its own events and is never locked. */
  async transition(orderId: string, to: OrderStatus, actorId: string | null, note?: string, notify = true, user?: SessionUserDTO) {
    if (to === 'HANDED_OVER') throw new BadRequestException('Handed over requires an accepted Handover or a successful Pathao booking');
    if (actorId !== null && to === 'REJECTED') throw fieldError('reason', 'Use Reject order and choose a listed reason');
    if (actorId !== null && OUTCOME_STATUSES.includes(to)) throw new BadRequestException('Use the delivery outcome form to record kept items and cash collected');
    if (to === 'CONFIRMED') return this.confirm(orderId, actorId, { note }, notify, user);
    if (actorId !== null && to === 'PACKED') await this.cutoff.assertAllowed('packing', user, { type: 'Order', id: orderId });
    return this.change(orderId, to, actorId, note, notify);
  }

  private async change(orderId: string, to: OrderStatus, actorId: string | null, note: string | undefined, notify: boolean, { onlyUnpaid, ...extra }: { onlyUnpaid?: boolean; rejectReason?: string } = {}) {
    const order = await this.db.order.findUnique({ where: { id: orderId }, include: orderInclude });
    if (!order) throw new NotFoundException('Order not found');
    if (onlyUnpaid && !isUnpaidOnline(order)) throw new ConflictException('The order is no longer awaiting payment');
    this.assertMove(order, to);
    const release = await this.db.$transaction((tx) => this.move(tx, order, to, actorId, note, extra));
    if (release) await this.afterStockChange(order.items.map((i) => i.productId));
    // The gateway or the payment window ended it, not the customer: callers can still win this sale. Never lets the cancellation itself fail.
    if (to === 'CANCELLED' && actorId === null && isUnpaidOnline(order)) await reopenLeadForOrder(this.db, orderId).catch((e: Error) => this.log.warn(`Incomplete order not reopened: ${e.message}`));
    const fresh = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: orderInclude });
    if (notify) await this.sendOrderEmail(fresh, to.toLowerCase());
    return fresh;
  }

  /** PACKED to HANDED_OVER inside the caller's transaction, so a Handover moves all its orders or none. Call `notifyHandedOver` after it commits. */
  async handOverIn(tx: Tx, orderId: string, actorId: string, note: string) {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: orderInclude });
    if (!order) throw new NotFoundException('Order not found');
    this.assertMove(order, 'HANDED_OVER');
    await this.move(tx, order, 'HANDED_OVER', actorId, note);
  }

  /** The Customer's "on its way" email for an order `handOverIn` moved; the mail key makes a repeat harmless. */
  async notifyHandedOver(orderId: string) {
    await this.sendOrderEmail(await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: orderInclude }), 'handed_over');
  }

  /**
   * Delivered, Partial delivery or Returned for a Handed-over order, inside the caller's transaction (the caller has checked whose order it is). The
   * kept quantity per line, the total to collect and the cash taken are stored, the status moves through `move`, and the Customer's counts are
   * recorded for what they kept. Final: a second outcome is refused here; a Manager uses `changeOutcomeIn`. Call `notifyOutcome` after it commits.
   */
  async recordOutcomeIn(tx: Tx, orderId: string, input: DeliveryOutcomeInput, actorId: string) {
    // Serialize with Advance verification before reading the cash due.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR NO KEY UPDATE`);
    const order = await tx.order.findUnique({ where: { id: orderId }, include: orderInclude });
    if (!order) throw new NotFoundException('Order not found');
    if (OUTCOME_STATUSES.includes(order.status)) throw new BadRequestException('The outcome of this order is already set. Only a Manager can change it.');
    this.assertMove(order, input.outcome);
    const s = settleOutcome(order, input);
    await this.move(tx, order, s.status, actorId, input.note, { outcomeAt: new Date(), outcomeTotal: s.total, cashCollected: s.cashCollected, ...(order.customDeliveryManName ? { customDeliveryStatus: s.status } : {}) }, s.total);
    await this.stampOutcome(tx, order, s, actorId, input.note);
    await postOutcome(tx, { orderId, orderNumber: orderNumber(order.number), status: s.status, cashCollected: s.cashCollected, actorId, changed: false });
    return s;
  }

  /**
   * A Manager corrects an outcome that was already set, with a note. The Customer's old outcome is taken back and the new one counted, so nothing is
   * counted twice. A correction cannot undo goods already received or recorded missing.
   */
  async changeOutcomeIn(tx: Tx, orderId: string, input: DeliveryOutcomeInput, actorId: string, note: string) {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR NO KEY UPDATE`);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM "OrderItem" WHERE "orderId" = ${orderId} ORDER BY id FOR UPDATE`);
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { ...orderInclude, items: { include: {
      missingGoods: { select: { quantity: true } },
      returnLines: { select: { open: true, quantity: true, fitQuantity: true, unfitQuantity: true, return: { select: { late: true } } } },
    } } } });
    if (!order) throw new NotFoundException('Order not found');
    if (!OUTCOME_STATUSES.includes(order.status)) throw new BadRequestException(`Only an order with a delivery outcome can be changed (this one is ${order.status})`);
    // A previous COD outcome marked this order paid; it was not prepaid.
    const s = settleOutcome(order.paymentMethod === 'cod' ? { ...order, paymentStatus: 'UNPAID' } : order, input);
    for (const [n, item] of order.items.entries()) {
      const refused = item.quantity - s.kept[n].keptQuantity;
      const missing = item.missingGoods.reduce((sum, m) => sum + m.quantity, 0);
      if (refused < missing) throw fieldError('lines', `${item.productName} has ${missing} Missing goods recorded, more than the ${refused} now refused`);
      let received = 0;
      for (const line of item.returnLines) {
        const units = line.open ? line.quantity : (line.fitQuantity ?? 0) + (line.unfitQuantity ?? 0);
        if (line.return.late && units) throw fieldError('lines', 'The outcome cannot be changed after a late return');
        received += units;
      }
      if (refused < missing + received) throw fieldError('lines', `${item.productName} has ${received} units returned and ${missing} missing, more than the ${refused} now refused`);
    }
    const was = order.status; const to = s.status; const cod = order.paymentMethod === 'cod'; const paid = cod && to !== 'RETURNED';
    const r = await tx.order.updateMany({ where: { id: orderId, status: was, outcomeAt: order.outcomeAt }, data: { status: to, outcomeAt: new Date(), outcomeTotal: s.total, cashCollected: s.cashCollected, ...(order.customDeliveryManName ? { customDeliveryStatus: to } : {}), ...(cod ? { paymentStatus: paid ? 'PAID' : 'UNPAID' } : {}) } });
    if (!r.count) throw new ConflictException('The order was changed by someone else. Reload and try again.');
    await this.customers.reverse(tx, order.userId, was === 'RETURNED' ? 'RETURNED' : 'DELIVERED', order.outcomeTotal ?? order.grandTotal);
    await this.customers.record(tx, order.userId, to === 'RETURNED' ? 'RETURNED' : 'DELIVERED', s.total);
    if (cod) await tx.payment.updateMany({ where: { orderId, provider: 'cod' }, data: paid ? { status: 'PAID', amount: s.total } : { status: 'UNPAID' } });
    if (to !== 'RETURNED') await tx.shipment.updateMany({ where: { orderId, status: { in: ['PENDING', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'RETURNED'] } }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
    else await tx.shipment.updateMany({ where: { orderId, status: 'DELIVERED' }, data: { status: 'RETURNED' } });
    if (was !== to) await tx.orderStatusHistory.create({ data: { orderId, fromStatus: was, toStatus: to, note, actorId } });
    await tx.orderLog.create({ data: { orderId, actorId, field: 'status', fromValue: was, toValue: to, note: `Outcome changed by a Manager: ${note}` } });
    await this.stampOutcome(tx, order, s, actorId, note);
    await postOutcome(tx, { orderId, orderNumber: orderNumber(order.number), status: s.status, cashCollected: s.cashCollected, actorId, changed: true, note });
    return s;
  }

  /** The kept quantity of every line and the cash taken, written with the outcome; the Order log shows who set them, when, and what each line was. */
  private async stampOutcome(tx: Tx, order: OrderRow, s: Settled, actorId: string, note?: string) {
    for (const k of s.kept) {
      const item = order.items.find((i) => i.id === k.itemId)!;
      await tx.orderItem.update({ where: { id: k.itemId }, data: { keptQuantity: k.keptQuantity } });
      if (s.status === 'PARTIAL_DELIVERY' || item.keptQuantity !== null) await tx.orderLog.create({ data: { orderId: order.id, actorId, field: 'keptQuantity', itemId: k.itemId, fromValue: String(item.keptQuantity ?? item.quantity), toValue: String(k.keptQuantity), note } });
    }
    await tx.orderLog.create({ data: { orderId: order.id, actorId, field: 'cashCollected', fromValue: s.expectedCash, toValue: s.cashCollected, note } });
  }

  /** After an outcome commits: the Customer's email (the mail key makes a repeat harmless) and, for Delivered and Partial delivery, the Delivered SMS, once per order. */
  async notifyOutcome(orderId: string, to: OutcomeStatus) {
    await this.sendOrderEmail(await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: orderInclude }), to.toLowerCase()).catch((e: Error) => this.log.warn(e.message));
    if (to === 'RETURNED') return;
    if (await this.db.smsLog.findFirst({ where: { orderId, purpose: ORDER_SMS_PURPOSE.delivered }, select: { id: true } })) return;
    await this.orderSms.send(orderId, 'delivered');
  }

  private async reasons(key: string): Promise<string[]> {
    const s = await this.db.setting.findUnique({ where: { key } });
    return Array.isArray(s?.value) ? s.value.filter((r): r is string => typeof r === 'string') : [];
  }
  /** The reasons a Reject can give: the `order.rejectReasons` setting. */
  rejectReasons() { return this.reasons('order.rejectReasons'); }
  /** The reasons a Cancel can give: the `order.cancelReasons` setting. */
  cancelReasons() { return this.reasons('order.cancelReasons'); }

  /** Pending only. Counts as a Rejected order for the Customer, and gives back any stock the order took at checkout before Confirm existed. */
  async reject(orderId: string, actorId: string, b: { reason: string; note?: string }, user?: SessionUserDTO) {
    await this.cutoff.assertAllowed('confirm', user, { type: 'Order', id: orderId });
    if (!(await this.rejectReasons()).includes(b.reason)) throw fieldError('reason', 'Choose one of the listed reasons');
    const order = await this.db.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status !== 'PENDING') throw new BadRequestException(`Only a Pending order can be rejected (this one is ${order.status})`);
    const fresh = await this.change(orderId, 'REJECTED', actorId, b.note ? `${b.reason}: ${b.note}` : b.reason, true, { rejectReason: b.reason });
    await this.orderSms.send(orderId, 'rejected');
    return fresh;
  }

  /**
   * Confirmed or Packed only: the parcel has not left the store. The reason goes on the Order log and the customer timeline; move() gives each line
   * back to the Batch it was taken from (CANCEL movements). The Customer's counts do not change: a cancel is not a delivery, refusal or return.
   */
  async cancel(orderId: string, actorId: string, b: { reason: string; note?: string }) {
    if (!(await this.cancelReasons()).includes(b.reason)) throw fieldError('reason', 'Choose one of the listed reasons');
    const order = await this.db.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!order) throw new NotFoundException('Order not found');
    if (['HANDED_OVER', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'].includes(order.status)) throw new BadRequestException(`This order was already handed over, so it cannot be cancelled (it is ${order.status})`);
    if (order.status !== 'CONFIRMED' && order.status !== 'PACKED') throw new BadRequestException(`Only a Confirmed or Packed order can be cancelled (this one is ${order.status})`);
    return this.change(orderId, 'CANCELLED', actorId, b.note ? `${b.reason}: ${b.note}` : b.reason, true);
  }

  private async confirmCharge(tx: Tx, order: Pick<OrderRow, 'id' | 'paymentMethod' | 'couponCode'>, location: { policeStationId: string; districtId?: string; divisionId?: string }, net: number) {
    const { policeStationId, districtId, divisionId } = location;
    const station = await tx.policeStation.findFirst({ where: { id: policeStationId, isActive: true, districtId, district: { divisionId } }, select: { district: { select: { name: true } } } });
    if (!station) throw fieldError('shippingAddress.policeStationId', 'Choose an active Police station in the selected division and district');
    const free = order.couponCode && await tx.couponUsage.findFirst({ where: { orderId: order.id, coupon: { type: 'FREE_SHIPPING' } }, select: { id: true } });
    const { charge } = await delivery(tx, { district: null, policeStationId }, net, !!free);
    if (!charge) throw fieldError('shippingAddress.policeStationId', 'Delivery is not available for this Police station');
    if (order.paymentMethod === 'cod' && !charge.codAllowed) throw fieldError('shippingAddress.policeStationId', 'Cash on delivery is not available for this delivery zone');
    return { district: station.district.name, zoneName: charge.zoneName, deliveryCharge: fromMinor(charge.costMinor) };
  }

  async previewDelivery(id: string, q: { policeStationId: string; districtId: string; divisionId: string; subtotal: string }) {
    const order = await this.db.order.findUnique({ where: { id }, select: { id: true, paymentMethod: true, couponCode: true } });
    if (!order) throw new NotFoundException('Order not found');
    const [quote, suggestedPartner, partners] = await Promise.all([
      this.confirmCharge(this.db, order, q, toMinor(q.subtotal)),
      partnerForStation(this.db, q.policeStationId),
      this.db.deliveryPartner.findMany({ where: assignablePartner, select: { id: true, name: true, kind: true }, orderBy: { name: 'asc' } }),
    ]);
    return { ...quote, suggestedPartner, partners };
  }

  /**
   * Confirms a Pending order (an online one only once it is paid). In one transaction, under the order row lock and the
   * variants' stock locks: applies the edits (each logged old -> new), refuses when any line is short (changing nothing),
   * takes stock first-expiry-first-out, copies each line's Batch and unit cost, assigns the next invoice number,
   * sets the delivery date and the Target credit Employee, and moves the order to Confirmed.
   * An order placed before Confirm took stock already holds its checkout Sale: only the difference is taken or given back.
   */
  async confirm(orderId: string, actorId: string | null, input: OrderConfirmInput = {}, notify = true, user?: SessionUserDTO) {
    if (actorId !== null) await this.cutoff.assertAllowed('confirm', user, { type: 'Order', id: orderId });
    const productIds = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`);
      const order = await tx.order.findUnique({ where: { id: orderId }, include: orderInclude });
      if (!order) throw new NotFoundException('Order not found');
      this.assertMove(order, 'CONFIRMED');

      const byId = new Map(order.items.map((i) => [i.id, i]));
      for (const e of input.items ?? []) if (!byId.has(e.itemId)) throw fieldError('items', 'This order has no such line');
      const qty = new Map((input.items ?? []).map((e) => [e.itemId, e.quantity]));
      const lines = order.items.map((item) => ({ item, quantity: qty.get(item.id) ?? item.quantity }));

      // Stock first: nothing is written until every line is known to be covered.
      const need = new Map<string, number>();
      for (const l of lines) if (l.item.variantId) need.set(l.item.variantId, (need.get(l.item.variantId) ?? 0) + l.quantity);
      const variants = [...need].sort(([a], [b]) => a.localeCompare(b));
      const inv = new Map((await this.stock.lock(tx, variants.map(([v]) => v))).map((r) => [r.variantId, r]));
      const held = await this.heldStock(tx, orderId);
      const short: { itemId: string; variantId: string; sku: string | null; needed: number; available: number; message: string }[] = [];
      for (const [variantId, n] of variants) {
        const i = inv.get(variantId); const h = held.get(variantId) ?? 0;
        // A backorder can be placed, but Confirm promises the entire quantity for packing.
        if (!i?.trackInventory || n <= h) continue;
        const { shortage } = await this.stock.allocate(tx, variantId, n - h);
        if (shortage <= 0) continue;
        const item = lines.find((l) => l.item.variantId === variantId)!.item;
        short.push({ itemId: item.id, variantId, sku: item.sku, needed: n, available: n - shortage, message: `${item.productName}${item.variantName ? ` (${item.variantName})` : ''}${item.sku ? ` [${item.sku}]` : ''}: ${n} ordered, ${n - shortage} in stock` });
      }
      if (short.length) throw new ConflictException({ message: `Not enough stock for ${short.length === 1 ? 'one item' : `${short.length} items`}`, errors: short.map((s) => ({ path: `items.${s.itemId}`, message: s.message })), short });

      // Edits and totals.
      const lineMinor = lines.map((l) => (l.quantity === l.item.quantity ? money(l.item.lineTotal) : money(l.item.unitPrice) * l.quantity));
      const subtotal = lineMinor.reduce((s, n) => s + n, 0);
      const discount = input.discount === undefined ? money(order.discountTotal) : toMinor(input.discount);
      if (discount > subtotal) throw fieldError('discount', 'The discount cannot be more than the items total');
      const address = order.addresses.find((a) => a.type === 'SHIPPING');
      const edit = input.shippingAddress;
      if (edit && !address) throw fieldError('shippingAddress', 'This order has no shipping address');
      const discountedSubtotal = subtotal - discount;
      // Preserve the checkout/manual charge when neither the destination nor the discounted amount changed.
      const location = edit ?? (address?.policeStationId && discountedSubtotal !== money(order.subtotal) - money(order.discountTotal) ? { policeStationId: address.policeStationId } : null);
      const quote = location ? await this.confirmCharge(tx, order, location, discountedSubtotal) : null;
      const shipping = toMinor(input.deliveryCharge ?? quote?.deliveryCharge ?? order.shippingTotal);
      await assertAssignable(tx, input.packingPartnerId, null);
      const total = discountedSubtotal + shipping + money(order.packagingTotal) + money(order.taxTotal);
      if (total !== money(order.grandTotal) && order.paymentStatus === 'PAID') throw fieldError('items', "A paid order's total cannot be changed");
      const day = input.deliveryDate ?? dhakaDay(1);
      if (day < dhakaDay()) throw fieldError('deliveryDate', 'The delivery date cannot be in the past');

      const log = (field: string, fromValue: string | null, toValue: string, extra: { itemId?: string; note?: string } = {}) => tx.orderLog.create({ data: { orderId, actorId, field, fromValue, toValue, ...extra } });
      for (const [n, l] of lines.entries()) {
        if (l.quantity === l.item.quantity) continue;
        await tx.orderItem.update({ where: { id: l.item.id }, data: { quantity: l.quantity, lineTotal: fromMinor(lineMinor[n]) } });
        if (l.item.productId) await tx.product.updateMany({ where: { id: l.item.productId }, data: { salesCount: { increment: l.quantity - l.item.quantity } } });
        await log('quantity', String(l.item.quantity), String(l.quantity), { itemId: l.item.id, note: `${l.item.productName}${l.item.variantName ? ` (${l.item.variantName})` : ''}` });
      }
      if (discount !== money(order.discountTotal)) await log('discount', order.discountTotal.toFixed(2), fromMinor(discount));
      if (edit && address && quote) {
        const updated = await tx.orderAddress.update({ where: { id: address.id }, data: {
          fullName: edit.fullName, phone: edit.phone ? normalizeBdPhone(edit.phone) : undefined, line1: edit.line1,
          line2: edit.line2 === '' ? null : edit.line2, area: edit.area === '' ? null : edit.area,
          city: edit.city === '' ? null : edit.city, postcode: edit.postcode === '' ? null : edit.postcode,
          district: quote.district, policeStationId: edit.policeStationId,
        } });
        const fields = [
          ['fullName', 'Recipient'], ['phone', 'Phone'], ['line1', 'Line 1'], ['line2', 'Line 2'],
          ['area', 'Area'], ['city', 'City'], ['district', 'District'], ['postcode', 'Postcode'],
        ] as const;
        const snapshot = (a: typeof updated) => fields.map(([key, label]) => `${label}: ${a[key] === null ? '—' : JSON.stringify(a[key])}`).join(', ');
        const before = snapshot(address); const after = snapshot(updated);
        if (before !== after) await log('shippingAddress', before, after);
        if (address.policeStationId !== updated.policeStationId) await log('policeStationId', address.policeStationId, edit.policeStationId);
      }
      if (quote && quote.zoneName !== order.shippingMethodName) await log('shippingMethodName', order.shippingMethodName, quote.zoneName);
      if (input.packingPartnerId && input.packingPartnerId !== order.packingPartnerId) await log('packingPartnerId', order.packingPartnerId, input.packingPartnerId);
      if (shipping !== money(order.shippingTotal)) await log('deliveryCharge', order.shippingTotal.toFixed(2), fromMinor(shipping));
      await log('deliveryDate', order.deliveryDate?.toISOString().slice(0, 10) ?? null, day);
      if (total !== money(order.grandTotal)) await tx.payment.updateMany({ where: { orderId, status: { in: ['UNPAID', 'PENDING'] } }, data: { amount: fromMinor(total) } });

      // Stock: take what the order does not hold yet, or give back an excess and take the new quantity.
      const ref = { kind: 'SALE' as const, referenceType: 'order', referenceId: orderId, actorId };
      for (const [variantId, n] of variants) {
        const h = held.get(variantId) ?? 0;
        if (n > h) await this.stock.take(tx, { variantId, quantity: n - h, ...ref });
        else if (n < h) { await this.stock.restore(tx, { variantId, orderId, actorId }); await this.stock.take(tx, { variantId, quantity: n, ...ref }); }
      }

      // Each line's Batch and cost: from the order's net movements, first-expiry-first-out. Several Batches: the first, and the quantity-weighted average cost.
      const net = await tx.stockMovement.groupBy({ by: ['variantId', 'batchId'], where: { referenceType: 'order', referenceId: orderId, kind: { in: ['SALE', 'CANCEL'] } }, _sum: { quantity: true } });
      const batches = new Map((await tx.stockBatch.findMany({ where: { id: { in: net.map((r) => r.batchId) } } })).map((b) => [b.id, b]));
      const pool = new Map<string, { batch: Prisma.StockBatchGetPayload<object>; left: number }[]>();
      for (const r of net) if ((r._sum.quantity ?? 0) < 0) pool.set(r.variantId, [...(pool.get(r.variantId) ?? []), { batch: batches.get(r.batchId)!, left: -(r._sum.quantity ?? 0) }]);
      for (const p of pool.values()) p.sort((a, b) => (a.batch.expiresAt?.getTime() ?? Infinity) - (b.batch.expiresAt?.getTime() ?? Infinity) || a.batch.receivedAt.getTime() - b.batch.receivedAt.getTime() || a.batch.id.localeCompare(b.batch.id));
      for (const l of lines) {
        let want = l.quantity; let cost = 0; let first: string | null = null;
        for (const p of l.item.variantId ? pool.get(l.item.variantId) ?? [] : []) {
          const n = Math.min(want, p.left);
          if (n <= 0) continue;
          first ??= p.batch.id; cost += money(p.batch.unitCost) * n; p.left -= n; want -= n;
        }
        const got = l.quantity - want;
        await tx.orderItem.update({ where: { id: l.item.id }, data: got ? { batchId: first, unitCost: fromMinor(Math.round(cost / got)) } : { batchId: null, unitCost: null } });
      }

      // Reduce the automatic Discount first. Even at zero, a confirmed order still counts as a coupon use.
      const auto = order.autoDiscountTotal ? money(order.autoDiscountTotal) : 0;
      const coupon = order.couponCode ? money(order.discountTotal) - auto : 0;
      const autoKept = Math.min(auto, Math.max(0, discount - coupon));
      const autoEdit = autoKept === auto ? {} : { autoDiscountTotal: autoKept ? fromMinor(autoKept) : null, autoDiscountName: autoKept ? order.autoDiscountName : null };
      if (discount < coupon) await tx.couponUsage.update({ where: { orderId }, data: { discount: fromMinor(discount) } });

      // Last, because the counter row stays locked until this transaction ends: numbers are gapless and a rollback gives its number back.
      const [{ value: invoiceNumber }] = await tx.$queryRaw<{ value: number }[]>(Prisma.sql`INSERT INTO "Counter" ("key", "value") VALUES ('invoice', 1) ON CONFLICT ("key") DO UPDATE SET "value" = "Counter"."value" + 1 RETURNING "value"`);
      await this.move(tx, order, 'CONFIRMED', actorId, input.note, { subtotal: fromMinor(subtotal), discountTotal: fromMinor(discount), ...autoEdit, shippingTotal: fromMinor(shipping), shippingMethodName: quote?.zoneName, packingPartnerId: input.packingPartnerId, grandTotal: fromMinor(total), invoiceNumber, deliveryDate: new Date(`${day}T00:00:00.000Z`), confirmedAt: new Date(), targetCreditId: order.createdById ?? actorId });
      return order.items.map((i) => i.productId);
    }, { timeout: 30_000 });

    await this.afterStockChange(productIds);
    const fresh = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, include: orderInclude });
    if (notify) { await this.sendOrderEmail(fresh, 'confirmed'); await this.orderSms.send(orderId, 'confirmed'); }
    return fresh;
  }

  /** Active Delivery partners staff can pick directly on an Order Detail page (in-house first, then couriers). */
  async assignablePartners(): Promise<AssignablePartnerOptionDTO[]> {
    const rows = await this.db.deliveryPartner.findMany({
      where: assignablePartner,
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, kind: true, phone: true, employee: { select: { phone: true } } },
    });
    return rows.map((p) => ({ id: p.id, name: p.name, kind: p.kind as PartnerKind, phone: p.phone ?? p.employee?.phone ?? null }));
  }

  /**
   * Assigns an existing Delivery partner or a custom delivery man (name + phone) to an order, or clears it when both are empty.
   * Allowed while Pending, Confirmed or Packed. Logs to OrderLog and optionally sends an SMS to the customer. The daily cutoff locks assigning, not clearing.
   */
  async assignDeliveryMan(orderId: string, actorId: string, input: CustomDeliveryManInput, user?: SessionUserDTO): Promise<CustomDeliveryManDTO | null> {
    if (input.partnerId || input.name) await this.cutoff.assertAllowed('dispatch', user, { type: 'Order', id: orderId });
    const format = (name: string | null, phone: string | null) => (name ? (phone ? `${name} (${phone})` : name) : null);
    const cleanPhone = (raw: string | null) => {
      if (!raw) return null;
      const normalized = normalizeBdPhone(raw);
      return BD_PHONE_REGEX.test(normalized) ? normalized : raw;
    };
    const result = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`);
      const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, status: true, customDeliveryPartnerId: true, customDeliveryManName: true, customDeliveryManPhone: true, customDeliveryManNote: true, customDeliveryStatus: true } });
      if (!order) throw new NotFoundException('Order not found');
      if (!['PENDING', 'CONFIRMED', 'PACKED'].includes(order.status)) {
        throw new BadRequestException(`Delivery man can only be assigned while the order is Pending, Confirmed or Packed (this one is ${order.status})`);
      }

      let partner: { id: string; name: string; kind: PartnerKind; phone: string | null } | null = null;
      let nextName: string | null = null;
      let nextPhone: string | null = null;
      let nextNote: string | null = null;
      let nextStatus: CustomDeliveryStatus | null = null;

      if (input.partnerId) {
        const found = await tx.deliveryPartner.findFirst({
          where: { id: input.partnerId, ...assignablePartner },
          select: { id: true, name: true, kind: true, phone: true, employee: { select: { phone: true } } },
        });
        if (!found) throw fieldError('partnerId', 'Choose an active Delivery partner');
        partner = { id: found.id, name: found.name, kind: found.kind as PartnerKind, phone: found.phone ?? found.employee?.phone ?? null };
        nextName = found.name;
        nextPhone = cleanPhone(input.phone ?? partner.phone);
        nextNote = input.note ?? null;
        nextStatus = input.deliveryStatus ?? ((order.customDeliveryStatus as CustomDeliveryStatus | null) ?? 'ASSIGNED');
      } else if (input.name) {
        nextName = input.name;
        nextPhone = cleanPhone(input.phone ?? null);
        nextNote = input.note ?? null;
        nextStatus = input.deliveryStatus ?? ((order.customDeliveryStatus as CustomDeliveryStatus | null) ?? 'ASSIGNED');
      } else if (input.phone || input.note) {
        throw fieldError('name', 'Enter the delivery man name or choose a Delivery partner');
      }

      const beforeText = format(order.customDeliveryManName, order.customDeliveryManPhone);
      const afterText = format(nextName, nextPhone);
      await tx.order.update({
        where: { id: orderId },
        data: { customDeliveryPartnerId: partner?.id ?? null, customDeliveryManName: nextName, customDeliveryManPhone: nextPhone, customDeliveryManNote: nextNote, customDeliveryStatus: nextStatus },
      });
      if (beforeText !== afterText || (order.customDeliveryPartnerId ?? null) !== (partner?.id ?? null) || (order.customDeliveryManNote ?? null) !== nextNote) {
        await tx.orderLog.create({
          data: { orderId, actorId, field: 'deliveryMan', fromValue: beforeText, toValue: afterText ?? 'Unassigned', note: nextNote ?? undefined },
        });
      }
      if (!nextName) return null;
      return {
        partnerId: partner?.id ?? null,
        partner: partner ? { id: partner.id, name: partner.name, kind: partner.kind } : null,
        name: nextName,
        phone: nextPhone,
        note: nextNote,
        status: nextStatus,
        custom: !partner,
      } satisfies CustomDeliveryManDTO;
    });

    if (result && input.notifyCustomer) {
      await this.orderSms.sendDeliveryManAssigned(orderId, { deliveryManName: result.name, deliveryManPhone: result.phone });
    }
    return result;
  }

  /**
   * Updates the delivery status for an order with an assigned Custom Delivery Man (`ASSIGNED`, `PICKED_UP`, `OUT_FOR_DELIVERY`, `ON_HOLD`, `DELIVERY_FAILED`).
   * Moving to `PICKED_UP`, `OUT_FOR_DELIVERY`, `ON_HOLD` or `DELIVERY_FAILED` from `CONFIRMED` or `PACKED` also transitions the order to `HANDED_OVER`
   * (packing first if `CONFIRMED`) so the order lifecycle stays consistent. The daily cutoff locks only that hand-over: an order already out can always be updated.
   */
  async updateDeliveryStatus(orderId: string, actorId: string, input: CustomDeliveryStatusUpdateInput, user?: SessionUserDTO) {
    const DELIVERY_LABELS: Record<CustomDeliveryStatusUpdateInput['status'], string> = {
      ASSIGNED: 'Assigned',
      PICKED_UP: 'Picked up',
      OUT_FOR_DELIVERY: 'Out for delivery',
      ON_HOLD: 'On hold',
      DELIVERY_FAILED: 'Delivery failed',
    };
    const out = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`);
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          ...orderInclude,
          customDeliveryPartner: { select: { id: true, name: true, kind: true } },
          handoverItems: { where: { open: true }, take: 1, select: { id: true } },
          consignment: { select: { state: true } },
        },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (!order.customDeliveryManName) throw new BadRequestException('Assign a delivery man before updating delivery status');
      if (['REJECTED', 'CANCELLED', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'].includes(order.status)) {
        throw new BadRequestException(`This order is closed (${order.status}), so delivery status cannot be changed`);
      }

      const prevStatus = order.customDeliveryStatus;
      let orderStatus: OrderStatus = order.status;
      let movedToHandedOver = false;

      if (input.status === 'ASSIGNED') {
        if (order.status === 'HANDED_OVER') throw new BadRequestException('Order is already Handed over; choose Picked up, Out for delivery, On hold or Delivery failed');
        await tx.order.update({ where: { id: orderId }, data: { customDeliveryStatus: 'ASSIGNED' } });
      } else {
        if (order.status === 'PENDING') throw new BadRequestException('Confirm the order before marking it picked up or out for delivery');
        if (order.status === 'CONFIRMED' || order.status === 'PACKED') {
          if (order.handoverItems.length) throw new BadRequestException('This order is already in an open Handover');
          if (order.consignment && ['STARTED', 'BOOKED', 'TIMED_OUT'].includes(order.consignment.state)) {
            throw new BadRequestException('This order already has a Pathao booking');
          }
          await this.cutoff.assertAllowed('dispatch', user, { type: 'Order', id: orderId });
          if (order.status === 'CONFIRMED') {
            await this.cutoff.assertAllowed('packing', user, { type: 'Order', id: orderId });
            await this.move(tx, order, 'PACKED', actorId, 'Packed for direct delivery');
          }
          const who = order.customDeliveryManPhone ? `${order.customDeliveryManName} (${order.customDeliveryManPhone})` : order.customDeliveryManName;
          const hoNote = `${DELIVERY_LABELS[input.status]} — ${who}${input.note ? ` (${input.note})` : ''}`;
          await this.handOverIn(tx, orderId, actorId, hoNote);
          orderStatus = 'HANDED_OVER';
          movedToHandedOver = true;
        }
        await tx.order.update({ where: { id: orderId }, data: { customDeliveryStatus: input.status } });
      }

      if (prevStatus !== input.status || input.note) {
        await tx.orderLog.create({
          data: { orderId, actorId, field: 'deliveryStatus', fromValue: prevStatus, toValue: input.status, note: input.note },
        });
      }

      return {
        status: orderStatus,
        movedToHandedOver,
        deliveryMan: {
          partnerId: order.customDeliveryPartnerId,
          partner: order.customDeliveryPartner ? { id: order.customDeliveryPartner.id, name: order.customDeliveryPartner.name, kind: order.customDeliveryPartner.kind as PartnerKind } : null,
          name: order.customDeliveryManName,
          phone: order.customDeliveryManPhone,
          note: order.customDeliveryManNote,
          status: input.status,
          custom: !order.customDeliveryPartnerId,
        } satisfies CustomDeliveryManDTO,
      };
    });

    if (input.notifyCustomer) {
      if (out.movedToHandedOver || input.status === 'OUT_FOR_DELIVERY') {
        if (out.movedToHandedOver) await this.notifyHandedOver(orderId).catch((e: Error) => this.log.warn(e.message));
        await this.orderSms.send(orderId, 'handedOver', { deliveryManName: out.deliveryMan.name, deliveryManPhone: out.deliveryMan.phone ?? undefined });
      } else {
        await this.orderSms.sendDeliveryStatusUpdate(orderId, DELIVERY_LABELS[input.status], { deliveryManName: out.deliveryMan.name, deliveryManPhone: out.deliveryMan.phone });
      }
    }
    return { id: orderId, status: out.status, deliveryMan: out.deliveryMan };
  }

  /**
   * Direct handover of a Packed order to its assigned Custom Delivery Man, bypassing barcode Handover scanning.
   * Refuses if the order is not Packed, has no assigned delivery man, is in an open Handover, or has a Pathao booking.
   */
  async handOverDirect(orderId: string, actorId: string, input: DirectHandOverInput, user?: SessionUserDTO) {
    await this.cutoff.assertAllowed('dispatch', user, { type: 'Order', id: orderId });
    const handed = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`);
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          id: true, status: true, customDeliveryPartnerId: true, customDeliveryManName: true, customDeliveryManPhone: true, customDeliveryManNote: true,
          customDeliveryPartner: { select: { id: true, name: true, kind: true } },
          handoverItems: { where: { open: true }, take: 1, select: { id: true } },
          consignment: { select: { state: true } },
        },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (order.status !== 'PACKED') throw new BadRequestException(`Only a Packed order can be handed over (this one is ${order.status})`);
      if (!order.customDeliveryManName) throw new BadRequestException('Assign a delivery man before handing over directly');
      if (order.handoverItems.length) throw new BadRequestException('This order is already in an open Handover');
      if (order.consignment && ['STARTED', 'BOOKED', 'TIMED_OUT'].includes(order.consignment.state)) {
        throw new BadRequestException('This order already has a Pathao booking');
      }
      const who = order.customDeliveryManPhone ? `${order.customDeliveryManName} (${order.customDeliveryManPhone})` : order.customDeliveryManName;
      const note = `Handed over to ${who}${input.note ? ` — ${input.note}` : ''}`;
      await this.handOverIn(tx, orderId, actorId, note);
      await tx.order.update({ where: { id: orderId }, data: { customDeliveryStatus: 'OUT_FOR_DELIVERY' } });
      return {
        deliveryMan: {
          partnerId: order.customDeliveryPartnerId,
          partner: order.customDeliveryPartner ? { id: order.customDeliveryPartner.id, name: order.customDeliveryPartner.name, kind: order.customDeliveryPartner.kind as PartnerKind } : null,
          name: order.customDeliveryManName,
          phone: order.customDeliveryManPhone,
          note: order.customDeliveryManNote,
          status: 'OUT_FOR_DELIVERY' as const,
          custom: !order.customDeliveryPartnerId,
        } satisfies CustomDeliveryManDTO,
      };
    });

    if (input.notifyCustomer) {
      await this.notifyHandedOver(orderId).catch((e: Error) => this.log.warn(e.message));
      await this.orderSms.send(orderId, 'handedOver', { deliveryManName: handed.deliveryMan.name, deliveryManPhone: handed.deliveryMan.phone ?? undefined });
    }
    return { id: orderId, status: 'HANDED_OVER' as const, deliveryMan: handed.deliveryMan };
  }

  /**
   * Asks PayStation about every attempt it has not confirmed yet, so an order is paid here even when the customer closed the browser and no IPN came.
   * Returns the orders that could not be checked: those must not be ended as unpaid.
   */
  async syncPaystation(minAgeMin = 2): Promise<Set<string>> {
    const unknown = new Set<string>(); if (!paystation.enabled()) return unknown;
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    // For automatic polling, the first minutes belong to the customer on PayStation's page; manual admin sync checks all open attempts immediately.
    const open = await this.db.payment.findMany({ where: { provider: 'paystation', status: { in: ['PENDING', 'FAILED'] }, ...(minAgeMin > 0 ? { createdAt: { lt: ago(minAgeMin) } } : {}), OR: [{ status: 'PENDING' }, { createdAt: { gt: ago(LATE_PAYMENT_MIN) } }] }, orderBy: { createdAt: 'asc' }, select: { id: true, orderId: true } });
    for (let i = 0; i < open.length; i += 5) await Promise.all(open.slice(i, i + 5).map((p) => this.confirmOnlinePayment('paystation', p.id).catch((e: Error) => { unknown.add(p.orderId); this.log.warn(`PayStation check of payment ${p.id}: ${e.message}`); })));
    return unknown;
  }

  /** Manual staff check of one order's PayStation payment against PayStation's live transaction-status API. */
  async syncOrderPayment(orderId: string) {
    const o = await this.db.order.findUnique({ where: { id: orderId }, include: { payments: { where: { provider: 'paystation' }, orderBy: { createdAt: 'desc' }, take: 1 } } });
    if (!o) throw new NotFoundException('Order not found');
    const payment = o.payments[0];
    if (o.paymentMethod !== 'paystation' || !payment) throw new BadRequestException('This order does not use PayStation');
    if (!paystation.enabled()) throw new BadRequestException('PayStation credentials are not configured on the server');
    const before = o.paymentStatus;
    if (payment.status !== 'PAID') await this.confirmOnlinePayment('paystation', payment.id);
    const fresh = await this.db.order.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, number: true, status: true, paymentStatus: true } });
    return { id: fresh.id, orderNumber: orderNumber(fresh.number), status: fresh.status, paymentStatus: fresh.paymentStatus, changed: fresh.paymentStatus !== before, onlinePayment: await this.gatewayDetails(orderId) };
  }

  /** Manual staff sync of all open PayStation attempts from Admin Settings. */
  async syncPaystationNow() {
    if (!paystation.enabled()) throw new BadRequestException('PayStation credentials are not configured on the server');
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const open = await this.db.payment.findMany({ where: { provider: 'paystation', status: { in: ['PENDING', 'FAILED'] }, OR: [{ status: 'PENDING' }, { createdAt: { gt: ago(LATE_PAYMENT_MIN) } }] }, orderBy: { createdAt: 'asc' }, select: { id: true, orderId: true } });
    let confirmed = 0; let failed = 0;
    for (let i = 0; i < open.length; i += 5) {
      await Promise.all(open.slice(i, i + 5).map(async (p) => {
        try {
          await this.confirmOnlinePayment('paystation', p.id);
          const now = await this.db.payment.findUnique({ where: { id: p.id }, select: { status: true } });
          if (now?.status === 'PAID') confirmed++;
        } catch (e) {
          failed++;
          this.log.warn(`PayStation manual check of payment ${p.id}: ${(e as Error).message}`);
        }
      }));
    }
    return { checked: open.length, confirmed, failed };
  }

  /** Live configuration summary for Admin Settings → PayStation setup. */
  async paystationSetup() {
    const missingConfig: string[] = [];
    if (!config.PAYSTATION_MERCHANT_ID) missingConfig.push('PAYSTATION_MERCHANT_ID');
    if (!config.PAYSTATION_PASSWORD) missingConfig.push('PAYSTATION_PASSWORD');
    const [awaitingCount, gw] = await Promise.all([
      this.db.order.count({ where: { status: 'PENDING', paymentMethod: 'paystation', paymentStatus: { not: 'PAID' } } }),
      this.db.financialAccount.findFirst({ where: { type: 'GATEWAY', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, provider: true } }),
    ]);
    let gatewayWallet: { id: string; name: string; provider: string | null; balance: string } | null = null;
    if (gw) {
      const bal = (await accountBalances(this.db, { accountId: gw.id })).get(gw.id) ?? 0;
      gatewayWallet = { ...gw, balance: fromMinor(bal) };
    }
    const base = config.PUBLIC_API_URL.replace(/\/$/, '');
    return {
      configured: paystation.enabled(),
      mode: config.PAYSTATION_SANDBOX ? ('sandbox' as const) : ('production' as const),
      merchantId: config.PAYSTATION_MERCHANT_ID ?? null,
      missingConfig,
      returnUrl: `${base}/api/v1/payments/paystation/return`,
      ipnUrl: `${base}/api/v1/payments/paystation/ipn`,
      awaitingCount,
      gatewayWallet,
    };
  }

  async expireUnpaid() {
    const unknown = await this.syncPaystation(); const limit = Date.now() - UNCHECKED_LIMIT_MIN * 60_000;
    const stale = await this.db.order.findMany({ where: { status: 'PENDING', paymentMethod: { not: 'cod' }, paymentStatus: { not: 'PAID' }, placedAt: { lt: new Date(Date.now() - PAYMENT_WINDOW_MIN * 60_000) } }, select: { id: true, placedAt: true } });
    for (const o of stale) if (!unknown.has(o.id) || o.placedAt.getTime() < limit) await this.change(o.id, 'CANCELLED', null, paymentCancellation.expired, true, { onlyUnpaid: true }).catch((e: Error) => this.log.warn(e.message));
  }

  private async sendOrderEmail(o: Prisma.OrderGetPayload<{ include: { items: true } }>, event: string) {
    if (!o.email) return; // guests may order with a phone number only
    const n = orderNumber(o.number);
    const text: Record<string, string> = { placed: 'We have received your order.', paid: 'Your payment is confirmed and we have received your order.', confirmed: 'Your order is confirmed.', packed: 'Your order is packed.', handed_over: 'Your order is on its way.', delivered: 'Your order was delivered.', partial_delivery: 'Part of your order was delivered.', returned: 'Your order was returned to us.', rejected: 'We could not accept your order.', cancelled: 'Your order was cancelled.', payment_failed: 'Your payment was not completed.' };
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
  /** Owner, or holder of the random token issued at checkout (in query or the checkout cookie). Anyone else gets 404. */
  async view(numberStr: string, req: AppRequest, token?: string, check = false) {
    let o = await this.db.order.findUnique({ where: { number: this.parseNumber(numberStr) }, include: orderInclude });
    const cookieToken = (req.cookies as Record<string, string> | undefined)?.[ORDER_ACCESS_COOKIE];
    const presented = token || cookieToken;
    const allowed = o && ((req.user && o.userId === req.user.id) || (presented && o.accessTokenHash === hashToken(presented)));
    if (!o || !allowed) throw new NotFoundException('Order not found');
    if (check && o.paymentMethod === 'paystation' && isUnpaidOnline(o) && paystation.enabled()) {
      const p = await this.db.payment.findFirst({ where: { orderId: o.id, provider: 'paystation' }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      if (p) {
        await this.confirmOnlinePayment('paystation', p.id).catch((e: Error) => this.log.warn(`PayStation check on order view ${orderNumber(o!.number)}: ${e.message}`));
        o = await this.db.order.findUniqueOrThrow({ where: { id: o.id }, include: orderInclude });
      }
    }
    return { ...orderDto(o), paidInAdvance: fromMinor(verifiedTotal(o.advances)), onlinePayment: o.paymentMethod !== 'cod' && o.paymentStatus === 'PAID' ? await this.gatewayDetails(o.id) : null };
  }
  /** What the gateway reported for a paid order, for the customer's receipt and the staff order page: its transaction ID and the card or wallet type. No card number is stored. */
  async gatewayDetails(orderId: string) {
    const tx = await this.db.paymentTransaction.findFirst({ where: { payment: { orderId }, type: 'VALIDATE', status: 'VALID' }, orderBy: { createdAt: 'desc' }, select: { payload: true } });
    const p = (tx?.payload ?? {}) as Record<string, unknown>; const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
    const payerPhone = text(p.payer_phone);
    return { transactionId: text(p.bank_tran_id), cardType: text(p.card_type), ...(payerPhone ? { payerPhone } : {}) };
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
    if (o.status !== 'PENDING' || o.paymentStatus === 'PAID') throw new ForbiddenException('This order can no longer be cancelled online');
    const unpaid = isUnpaidOnline(o);
    return orderDto(await this.change(o.id, unpaid ? 'CANCELLED' : 'REJECTED', userId, 'Cancelled by customer', unpaid, { onlyUnpaid: unpaid }));
  }
}
