import { isDeepStrictEqual } from 'node:util';
import { BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ALL_PERMISSIONS, bannerInputSchema, checkOrderSmsTemplate, confirmDeliveryQuery, couponInputSchema, CUTOFF_KEY, customDeliveryManSchema, customDeliveryStatusUpdateSchema, directHandOverSchema, discountInputSchema, homepageSectionInputSchema, manualOrderSchema, moneySchema, needsConfirmPermission, orderCancelSchema, orderConfirmSchema, orderRejectSchema, orderStatusUpdateSchema, packagingInputSchema, PERMISSIONS as P, shipmentInputSchema, slugSchema, staffCreateSchema, staffUpdateSchema } from "@roopelle/shared";
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { hashPassword } from '../auth/auth.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { imageUpload } from '../content/content.controller.js';
import { AdvancesService } from '../orders/advances.service.js';
import { orderInclude, OrdersService, orderNumber } from '../orders/orders.service.js';
import { paystation } from '../orders/payments.js';
import { rates } from '../customers/customers.controller.js';
import { CustomersService } from '../customers/customers.service.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import { CATEGORIES_KEY, COURIER_KEY, expenseCategoriesSchema, THRESHOLD_KEY } from '../expenses/expenses.service.js';
import { dup, pageQuery, type PageQuery } from './admin-catalog.controller.js';
import { cleanHtml } from './products.service.js';

const noteSchema = z.object({ body: z.string().trim().min(1).max(2000) });
const pageSchema = z.object({ slug: slugSchema, title: z.string().trim().min(1).max(200), content: z.string().max(200_000), seoTitle: z.string().max(200).nullish(), seoDescription: z.string().max(400).nullish(), isPublished: z.boolean().default(true) });
const settingSchema = z.object({ value: z.json() });
const settingsPatch = z.record(z.string(), z.json());
const choices = (max: number) => z.array(z.string().trim().min(1).max(max).regex(/^[^\r\n]+$/)).min(1, 'Keep at least one choice');
const choiceSchemas = new Map<string, z.ZodType>([
  [CATEGORIES_KEY, expenseCategoriesSchema], ['adjustment.reasons', choices(80)], ['returns.reasons', choices(80)],
  [COURIER_KEY, z.array(z.string().trim().min(1).max(60)).max(30)], [THRESHOLD_KEY, z.union([z.literal(''), moneySchema])],
  ['drop.callOutcomes', choices(80)], ['order.rejectReasons', choices(120)], ['order.cancelReasons', choices(120)],
]);
const staffSelect = { id: true, name: true, email: true, phone: true, joiningDate: true, status: true, lastLoginAt: true, roles: { select: { role: { select: { name: true } } } } } as const;
const staffRecord = (u: Prisma.UserGetPayload<{ select: typeof staffSelect }>) => ({ ...u, joiningDate: u.joiningDate?.toISOString().slice(0, 10) ?? null });
const permissionSetSchema = z.object({ permissions: z.array(z.enum(ALL_PERMISSIONS)).max(ALL_PERMISSIONS.length) });
const roleSchema = permissionSetSchema.extend({ name: z.string().trim().min(2).max(80).regex(/^[A-Z][A-Z0-9_]*$/, 'Use uppercase letters, numbers and underscores'), description: z.string().trim().max(500).optional() });
const requestStatus = z.object({ status: z.enum(['NEW', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']) });
const productRequestStatus = requestStatus.extend({ note: z.string().trim().min(1).max(2000) });
const reviewStatus = z.object({ status: z.enum(['APPROVED', 'REJECTED']) });
const orderSchema = z.object({ ids: z.array(z.string()).min(1).max(100) });
const lookupQuery = z.object({ phone: z.string().trim().min(1).max(30) });
const customerSearchQuery = z.object({ q: z.string().trim().max(120).default('') });
const variantQuery = z.object({ q: z.string().trim().max(100).optional() });
const customerOptionsQuery = z.object({ q: z.string().trim().max(120).optional(), id: z.string().max(64).optional() });
const chargeQuery = z.object({ policeStationId: z.string().min(1).max(64), subtotal: moneySchema.default('0') });
const promotionSchema = z.object({ name: z.string().trim().min(1).max(120), slug: slugSchema, description: z.string().max(500).nullish(), startsAt: z.coerce.date().nullish(), endsAt: z.coerce.date().nullish(), isActive: z.boolean().default(true), productIds: z.array(z.string()).max(500).default([]) });

@Controller('admin')
export class AdminStoreController {
  constructor(private readonly db: PrismaService, private readonly orders: OrdersService, private readonly audit: AuditService, private readonly redis: RedisService, private readonly storage: StorageService, private readonly aggregates: AggregateService, private readonly customers: CustomersService, private readonly advances: AdvancesService) {}
  private log(req: AppRequest, action: string, type: string, id: string | null, after?: unknown) { return this.audit.log(req.user!.id, action, type, id, undefined, after, req.ip); }
  private list<T>(total: number, items: T[], q: PageQuery) { return { items, total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) }; }

  /* ---------- dashboard ---------- */
  @RequirePermission(P.ORDER_VIEW) @Get('dashboard') async dashboard() {
    const recent = await this.db.order.findMany({ orderBy: { placedAt: 'desc' }, take: 8, select: { id: true, number: true, status: true, paymentMethod: true, paymentStatus: true, grandTotal: true, placedAt: true, customDeliveryManName: true, addresses: { where: { type: 'SHIPPING' }, take: 1, select: { fullName: true } }, shipments: { orderBy: { createdAt: 'desc' }, take: 1, select: { carrier: true } } } });
    return { recentOrders: recent.map(({ addresses, shipments, customDeliveryManName, ...o }) => ({ ...o, customerName: addresses[0]?.fullName ?? '', courier: shipments[0]?.carrier ?? customDeliveryManName, orderNumber: orderNumber(o.number) })) };
  }

  /* ---------- PayStation setup & sync ---------- */
  @RequirePermission(P.SETTINGS_EDIT) @Get('payments/paystation/setup') paystationSetup() { return this.orders.paystationSetup(); }
  @RequirePermission(P.SETTINGS_EDIT) @HttpCode(200) @Post('payments/paystation/check') async paystationCheck() {
    if (!paystation.enabled()) throw new BadRequestException('PayStation credentials are not configured on the server');
    return paystation.check();
  }
  @RequireAnyPermission(P.SETTINGS_EDIT, P.ORDER_EDIT) @HttpCode(200) @Post('payments/paystation/sync') async paystationSync(@Req() req: AppRequest) {
    const res = await this.orders.syncPaystationNow();
    await this.log(req, 'payment.paystation.sync', 'Payment', null, res);
    return res;
  }

  /* ---------- orders ---------- */
  @RequirePermission(P.ORDER_VIEW) @Get('orders/customer-options') customerOptions(@ZQuery(customerOptionsQuery) q: z.infer<typeof customerOptionsQuery>) {
    const phone = q.q?.replace(/[\s-]/g, '').replace(/^\+?88(?=01)/, '');
    return this.db.user.findMany({
      where: { isStaff: false, orders: { some: {} }, id: q.id || undefined, ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: phone } }] } : {}) },
      select: { id: true, name: true, phone: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 20,
    });
  }
  /* Manual orders: declared before `orders/:id`, so these words are never read as an id. All need Create orders. */
  @RequirePermission(P.ORDER_CREATE) @Get('orders/customer-search') customerSearch(@ZQuery(customerSearchQuery) q: z.infer<typeof customerSearchQuery>) { return this.customers.search(q.q); }
  @RequirePermission(P.ORDER_CREATE) @Get('orders/customer-lookup') customerLookup(@ZQuery(lookupQuery) q: z.infer<typeof lookupQuery>) { return this.customers.lookup(q.phone); }
  @RequirePermission(P.ORDER_CREATE) @Get('orders/variants') variants(@ZQuery(variantQuery) q: z.infer<typeof variantQuery>) { return this.orders.variants(q.q); }
  @RequirePermission(P.ORDER_CREATE) @Get('orders/delivery-charge') deliveryCharge(@ZQuery(chargeQuery) q: z.infer<typeof chargeQuery>) { return this.orders.deliveryCharge(q.policeStationId, q.subtotal); }
  /** Saves a phone or Facebook order as Pending. With `confirm`, Confirm runs right after (Confirm orders needed); short stock leaves the saved order Pending and lists the short lines. */
  @RequirePermission(P.ORDER_CREATE) @Post('orders/manual') async createManual(@ZBody(manualOrderSchema) b: z.infer<typeof manualOrderSchema>, @Req() req: AppRequest) {
    if (b.confirm && !req.user!.permissions.includes(P.ORDER_CONFIRM)) throw new ForbiddenException('You do not have permission to confirm orders');
    return this.orders.enterManual(req.user!, b, (action, id, after) => this.log(req, action, 'Order', id, after));
  }
  /** The reasons a Reject can give (the `order.rejectReasons` setting), for the Reject dialog. Declared before `orders/:id`. */
  @RequirePermission(P.ORDER_CONFIRM) @Get('orders/reject-reasons') async rejectReasons() { return { reasons: await this.orders.rejectReasons() }; }
  /** The reasons a Cancel can give (the `order.cancelReasons` setting), for the Cancel dialog. */
  @RequirePermission(P.ORDER_CANCEL) @Get('orders/cancel-reasons') async cancelReasons() { return { reasons: await this.orders.cancelReasons() }; }
  /** Active Delivery partners staff can assign directly on an Order Detail page. Declared before `orders/:id`. */
  @RequirePermission(P.ORDER_VIEW) @Get('orders/delivery-partners') deliveryPartners() { return this.orders.assignablePartners(); }
  @RequirePermission(P.ORDER_VIEW) @Get('orders/:id') async order(@Param('id') id: string, @Req() req: AppRequest) {
    const items = { omit: { unitCost: !req.user!.permissions.includes(P.PRODUCT_COST) } };
    const o = await this.db.order.findUnique({ where: { id }, omit: { accessTokenHash: true, ip: true, userAgent: true }, include: { ...orderInclude, items, advances: false, packingPartner: { select: { id: true, name: true, kind: true } }, customDeliveryPartner: { select: { id: true, name: true, kind: true } }, handoverItems: { where: { open: true }, take: 1, select: { id: true } }, addresses: { include: { policeStation: { select: { name: true, pathaoCityId: true, pathaoZoneId: true } } } }, statusHistory: { orderBy: { createdAt: 'asc' } }, notes: { orderBy: { createdAt: 'desc' } }, logs: { orderBy: { createdAt: 'asc' }, include: { actor: { select: { name: true } } } }, smsLogs: { orderBy: { createdAt: 'desc' } }, createdBy: { select: { id: true, name: true } }, targetCredit: { select: { id: true, name: true } }, consignment: true } });
    if (!o) throw new NotFoundException();
    // The customer's record, so staff can see how reliable they are before confirming.
    const u = o.userId ? await this.db.user.findUnique({ where: { id: o.userId }, select: { id: true, ordersCount: true, deliveredCount: true, returnedCount: true, rejectedCount: true, tag: true } }) : null;
    const t = await this.customers.thresholds();
    const customer = u ? { ...u, successRate: rates(u).successRate, risky: u.tag === 'RISKY' || (u.deliveredCount + u.returnedCount >= t.riskyMinOrders && (rates(u).successRate ?? 100) < t.riskyRate), riskyRate: t.riskyRate } : null;
    const { handoverItems, ...rest } = o;
    const deliveryMan = o.customDeliveryManName ? { partnerId: o.customDeliveryPartnerId, partner: o.customDeliveryPartner, name: o.customDeliveryManName, phone: o.customDeliveryManPhone, note: o.customDeliveryManNote, status: o.customDeliveryStatus, custom: !o.customDeliveryPartnerId } : null;
    return { ...rest, orderNumber: orderNumber(o.number), customer, deliveryMan, hasOpenHandover: handoverItems.length > 0, money: await this.advances.money(id), onlinePayment: o.paymentMethod !== 'cod' ? await this.orders.gatewayDetails(id) : null };
  }
  @RequirePermission(P.ORDER_EDIT) @Put('orders/:id/delivery-man') async deliveryMan(@Param('id') id: string, @ZBody(customDeliveryManSchema) b: z.infer<typeof customDeliveryManSchema>, @Req() req: AppRequest) {
    const deliveryMan = await this.orders.assignDeliveryMan(id, req.user!.id, b, req.user);
    await this.log(req, 'order.delivery-man', 'Order', id, deliveryMan ?? { cleared: true });
    return { deliveryMan };
  }
  @RequirePermission(P.ORDER_EDIT) @Patch('orders/:id/delivery-status') async deliveryStatus(@Param('id') id: string, @ZBody(customDeliveryStatusUpdateSchema) b: z.infer<typeof customDeliveryStatusUpdateSchema>, @Req() req: AppRequest) {
    const res = await this.orders.updateDeliveryStatus(id, req.user!.id, b, req.user);
    await this.log(req, 'order.delivery-status', 'Order', id, { status: res.status, deliveryStatus: res.deliveryMan.status, note: b.note });
    return res;
  }
  @RequirePermission(P.ORDER_EDIT) @HttpCode(200) @Post('orders/:id/hand-over') async handOverDirect(@Param('id') id: string, @ZBody(directHandOverSchema) b: z.infer<typeof directHandOverSchema>, @Req() req: AppRequest) {
    const res = await this.orders.handOverDirect(id, req.user!.id, b, req.user);
    await this.log(req, 'order.hand-over', 'Order', id, { status: res.status, deliveryMan: res.deliveryMan });
    return res;
  }
  @RequireAnyPermission(P.ORDER_EDIT, P.ORDER_CONFIRM) @HttpCode(200) @Post('orders/:id/sync-payment') async syncPayment(@Param('id') id: string, @Req() req: AppRequest) {
    const res = await this.orders.syncOrderPayment(id);
    if (res.changed) await this.log(req, 'order.payment.sync', 'Order', id, { paymentStatus: res.paymentStatus, status: res.status });
    return res;
  }
  @RequirePermission(P.ORDER_EDIT) @Patch('orders/:id/status') async status(@Param('id') id: string, @ZBody(orderStatusUpdateSchema) b: z.infer<typeof orderStatusUpdateSchema>, @Req() req: AppRequest) {
    if (b.status === 'CANCELLED') throw new BadRequestException('Cancelling needs a reason: use Cancel order');
    if (needsConfirmPermission(b.status) && !req.user!.permissions.includes(P.ORDER_CONFIRM)) throw new ForbiddenException('You do not have permission to confirm or reject orders');
    const before = await this.db.order.findUnique({ where: { id }, select: { status: true } });
    const o = await this.orders.transition(id, b.status, req.user!.id, b.note, b.notifyCustomer, req.user);
    await this.audit.log(req.user!.id, 'order.status', 'Order', id, before, { status: o.status }, req.ip);
    return { id: o.id, status: o.status, paymentStatus: o.paymentStatus };
  }
  @RequirePermission(P.ORDER_CONFIRM) @Get('orders/:id/confirm-delivery') previewDelivery(@Param('id') id: string, @ZQuery(confirmDeliveryQuery) q: z.infer<typeof confirmDeliveryQuery>) {
    return this.orders.previewDelivery(id, q);
  }
  /** Confirm a Pending order: edits, stock, invoice number and delivery date in one go. Short stock is a 409 listing the lines. */
  @RequirePermission(P.ORDER_CONFIRM) @HttpCode(200) @Post('orders/:id/confirm') async confirm(@Param('id') id: string, @ZBody(orderConfirmSchema) b: z.infer<typeof orderConfirmSchema>, @Req() req: AppRequest) {
    const o = await this.orders.confirm(id, req.user!.id, b, true, req.user);
    await this.log(req, 'order.confirm', 'Order', id, { status: o.status, invoiceNumber: o.invoiceNumber, deliveryDate: o.deliveryDate, grandTotal: o.grandTotal, packingPartnerId: o.packingPartnerId, edited: !!(b.items?.length || b.discount !== undefined || b.deliveryCharge !== undefined || b.shippingAddress || b.packingPartnerId) });
    return { id: o.id, status: o.status, invoiceNumber: o.invoiceNumber, deliveryDate: o.deliveryDate, grandTotal: o.grandTotal, shippingTotal: o.shippingTotal, packingPartnerId: o.packingPartnerId, targetCreditId: o.targetCreditId };
  }
  @RequirePermission(P.ORDER_CONFIRM) @HttpCode(200) @Post('orders/:id/reject') async reject(@Param('id') id: string, @ZBody(orderRejectSchema) b: z.infer<typeof orderRejectSchema>, @Req() req: AppRequest) {
    const o = await this.orders.reject(id, req.user!.id, b, req.user);
    await this.log(req, 'order.reject', 'Order', id, { status: o.status, reason: b.reason });
    return { id: o.id, status: o.status, rejectReason: o.rejectReason };
  }
  /** Confirmed or Packed only; the reason comes from `order.cancelReasons`. Stock goes back to the Batches it came from. */
  @RequirePermission(P.ORDER_CANCEL) @HttpCode(200) @Post('orders/:id/cancel') async cancel(@Param('id') id: string, @ZBody(orderCancelSchema) b: z.infer<typeof orderCancelSchema>, @Req() req: AppRequest) {
    const o = await this.orders.cancel(id, req.user!.id, b);
    await this.log(req, 'order.cancel', 'Order', id, { status: o.status, reason: b.reason });
    return { id: o.id, status: o.status };
  }
  @RequirePermission(P.ORDER_EDIT) @Post('orders/:id/notes') note(@Param('id') id: string, @ZBody(noteSchema) b: { body: string }, @Req() req: AppRequest) { return this.db.orderNote.create({ data: { orderId: id, body: b.body, authorId: req.user!.id } }).catch((e) => { throw dup(e); }); }
  @RequirePermission(P.ORDER_EDIT) @Post('orders/:id/shipments') async shipment(@Param('id') id: string, @ZBody(shipmentInputSchema) b: z.infer<typeof shipmentInputSchema>, @Req() req: AppRequest) {
    const { notifyCustomer, ...d } = b;
    const s = await this.db.shipment.create({ data: { orderId: id, ...d, status: 'IN_TRANSIT', shippedAt: new Date(), events: { create: { status: 'IN_TRANSIT', description: `Handed to ${b.carrier}` } } } }).catch((e) => { throw dup(e); });
    await this.log(req, 'order.shipment', 'Order', id, s);
    if (notifyCustomer) await this.orders.sendShipmentEmail(s);
    return s;
  }

  /* ---------- coupons & promotions ---------- */
  @RequirePermission(P.PROMOTION_EDIT) @Get('coupons') coupons() { return this.db.coupon.findMany({ orderBy: { createdAt: 'desc' } }); }
  @RequirePermission(P.PROMOTION_EDIT) @Post('coupons') async createCoupon(@ZBody(couponInputSchema) b: z.infer<typeof couponInputSchema>, @Req() req: AppRequest) { const c = await this.db.coupon.create({ data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'coupon.create', 'Coupon', c.id, c); return c; }
  @RequirePermission(P.PROMOTION_EDIT) @Put('coupons/:id') async updateCoupon(@Param('id') id: string, @ZBody(couponInputSchema) b: z.infer<typeof couponInputSchema>, @Req() req: AppRequest) { const c = await this.db.coupon.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'coupon.update', 'Coupon', id, c); return c; }
  @RequirePermission(P.PROMOTION_EDIT) @HttpCode(204) @Delete('coupons/:id') async deleteCoupon(@Param('id') id: string, @Req() req: AppRequest) {
    if (await this.db.couponUsage.count({ where: { couponId: id } })) await this.db.coupon.update({ where: { id }, data: { isActive: false } });
    else await this.db.coupon.deleteMany({ where: { id } });
    await this.log(req, 'coupon.delete', 'Coupon', id);
  }
  /** Automatic Discounts by items total. An order keeps the name and amount it got, so a Discount is simply deleted. */
  @RequirePermission(P.PROMOTION_EDIT) @Get('discounts') discounts() { return this.db.orderDiscount.findMany({ orderBy: [{ minSubtotal: 'asc' }, { name: 'asc' }] }); }
  @RequirePermission(P.PROMOTION_EDIT) @Post('discounts') async createDiscount(@ZBody(discountInputSchema) b: z.infer<typeof discountInputSchema>, @Req() req: AppRequest) { const d = await this.db.orderDiscount.create({ data: b }); await this.log(req, 'discount.create', 'OrderDiscount', d.id, d); return d; }
  @RequirePermission(P.PROMOTION_EDIT) @Put('discounts/:id') async updateDiscount(@Param('id') id: string, @ZBody(discountInputSchema) b: z.infer<typeof discountInputSchema>, @Req() req: AppRequest) { const d = await this.db.orderDiscount.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'discount.update', 'OrderDiscount', id, d); return d; }
  @RequirePermission(P.PROMOTION_EDIT) @HttpCode(204) @Delete('discounts/:id') async deleteDiscount(@Param('id') id: string, @Req() req: AppRequest) { await this.db.orderDiscount.deleteMany({ where: { id } }); await this.log(req, 'discount.delete', 'OrderDiscount', id); }
  @RequirePermission(P.PROMOTION_EDIT) @Get('promotions') promotions() { return this.db.promotion.findMany({ orderBy: { createdAt: 'desc' }, include: { products: { orderBy: { position: 'asc' }, include: { product: { select: { id: true, name: true } } } } } }); }
  @RequirePermission(P.PROMOTION_EDIT) @Post('promotions') createPromotion(@ZBody(promotionSchema) b: z.infer<typeof promotionSchema>, @Req() req: AppRequest) { return this.savePromotion(null, b, req); }
  @RequirePermission(P.PROMOTION_EDIT) @Put('promotions/:id') updatePromotion(@Param('id') id: string, @ZBody(promotionSchema) b: z.infer<typeof promotionSchema>, @Req() req: AppRequest) { return this.savePromotion(id, b, req); }
  private async savePromotion(id: string | null, { productIds, ...d }: z.infer<typeof promotionSchema>, req: AppRequest) {
    const p = await this.db.$transaction(async (tx) => {
      const x = id ? await tx.promotion.update({ where: { id }, data: d }) : await tx.promotion.create({ data: d });
      await tx.promotionProduct.deleteMany({ where: { promotionId: x.id } });
      await tx.promotionProduct.createMany({ data: [...new Set(productIds)].map((productId, position) => ({ promotionId: x.id, productId, position })) });
      return x;
    }).catch((e) => { throw dup(e); });
    await this.log(req, 'promotion.save', 'Promotion', p.id, p); await this.redis.invalidate('content');
    return p;
  }

  @RequirePermission(P.SETTINGS_EDIT) @Get('packaging') packaging() { return this.db.packagingOption.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }); }
  @RequirePermission(P.SETTINGS_EDIT) @Post('packaging') async createPackaging(@ZBody(packagingInputSchema) b: z.infer<typeof packagingInputSchema>, @Req() req: AppRequest) { const x = await this.db.packagingOption.create({ data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'packaging.create', 'PackagingOption', x.id, x); return x; }
  @RequirePermission(P.SETTINGS_EDIT) @Put('packaging/:id') async updatePackaging(@Param('id') id: string, @ZBody(packagingInputSchema) b: z.infer<typeof packagingInputSchema>, @Req() req: AppRequest) { const x = await this.db.packagingOption.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'packaging.update', 'PackagingOption', id, x); return x; }
  @RequirePermission(P.SETTINGS_EDIT) @HttpCode(204) @Delete('packaging/:id') async deletePackaging(@Param('id') id: string, @Req() req: AppRequest) { await this.db.packagingOption.deleteMany({ where: { id } }); await this.log(req, 'packaging.delete', 'PackagingOption', id); }

  /* ---------- content ---------- */
  @RequirePermission(P.CONTENT_EDIT) @Get('homepage') sections() { return this.db.homepageSection.findMany({ orderBy: { position: 'asc' } }); }
  @RequirePermission(P.CONTENT_EDIT) @Post('homepage') async createSection(@ZBody(homepageSectionInputSchema) b: z.infer<typeof homepageSectionInputSchema>, @Req() req: AppRequest) { const s = await this.db.homepageSection.create({ data: b }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'homepage.create', s.id); return s; }
  @RequirePermission(P.CONTENT_EDIT) @Put('homepage/:id') async updateSection(@Param('id') id: string, @ZBody(homepageSectionInputSchema) b: z.infer<typeof homepageSectionInputSchema>, @Req() req: AppRequest) { const s = await this.db.homepageSection.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'homepage.update', id); return s; }
  @RequirePermission(P.CONTENT_EDIT) @HttpCode(204) @Delete('homepage/:id') async deleteSection(@Param('id') id: string, @Req() req: AppRequest) { await this.db.homepageSection.deleteMany({ where: { id } }); await this.contentChanged(req, 'homepage.delete', id); }
  @RequirePermission(P.CONTENT_EDIT) @HttpCode(204) @Post('homepage/reorder') async reorder(@ZBody(orderSchema) b: { ids: string[] }, @Req() req: AppRequest) { await this.db.$transaction(b.ids.map((id, position) => this.db.homepageSection.updateMany({ where: { id }, data: { position } }))); await this.contentChanged(req, 'homepage.reorder', null); }
  @RequirePermission(P.BANNER_MANAGE) @Get('banners') banners() { return this.db.banner.findMany({ orderBy: [{ placement: 'asc' }, { position: 'asc' }] }); }
  @RequirePermission(P.BANNER_MANAGE) @Post('banners') async createBanner(@ZBody(bannerInputSchema) b: z.infer<typeof bannerInputSchema>, @Req() req: AppRequest) { const x = await this.db.banner.create({ data: b }); await this.contentChanged(req, 'banner.create', x.id); return x; }
  @RequirePermission(P.BANNER_MANAGE) @Put('banners/:id') async updateBanner(@Param('id') id: string, @ZBody(bannerInputSchema) b: z.infer<typeof bannerInputSchema>, @Req() req: AppRequest) { const x = await this.db.banner.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'banner.update', id); return x; }
  @RequirePermission(P.BANNER_MANAGE) @HttpCode(204) @Delete('banners/:id') async deleteBanner(@Param('id') id: string, @Req() req: AppRequest) { await this.db.banner.deleteMany({ where: { id } }); await this.contentChanged(req, 'banner.delete', id); }
  @RequirePermission(P.CONTENT_EDIT) @Post('media') @UseInterceptors(imageUpload()) async media(@Req() req: AppRequest, @UploadedFile() f?: Express.Multer.File) {
    if (!f) throw new BadRequestException('No image uploaded');
    const s = await this.storage.putImage(f.buffer, 'content', 2560);
    return this.db.mediaAsset.create({ data: { ...s, folder: 'content', createdById: req.user!.id } });
  }
  @RequirePermission(P.CONTENT_EDIT) @Get('pages') pages() { return this.db.page.findMany({ orderBy: { slug: 'asc' } }); }
  @RequirePermission(P.CONTENT_EDIT) @Post('pages') async createPage(@ZBody(pageSchema) b: z.infer<typeof pageSchema>, @Req() req: AppRequest) { const p = await this.db.page.create({ data: { ...b, content: cleanHtml(b.content) ?? '' } }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'page.create', p.id); return p; }
  @RequirePermission(P.CONTENT_EDIT) @Put('pages/:id') async updatePage(@Param('id') id: string, @ZBody(pageSchema) b: z.infer<typeof pageSchema>, @Req() req: AppRequest) { const p = await this.db.page.update({ where: { id }, data: { ...b, content: cleanHtml(b.content) ?? '' } }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'page.update', id); return p; }
  private async contentChanged(req: AppRequest, action: string, id: string | null) { await this.log(req, action, 'Content', id); await this.redis.invalidate('content'); }

  /* ---------- requests & reviews ---------- */
  @RequirePermission(P.REQUEST_MANAGE) @Get('requests/contact') contacts() { return this.db.contactRequest.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }); }
  @RequirePermission(P.REQUEST_MANAGE) @Patch('requests/contact/:id') contactStatus(@Param('id') id: string, @ZBody(requestStatus) b: z.infer<typeof requestStatus>) { return this.db.contactRequest.update({ where: { id }, data: { status: b.status } }).catch((e) => { throw dup(e); }); }
  @RequirePermission(P.REQUEST_MANAGE) @Get('requests/products') productRequests() { return this.db.productRequest.findMany({ orderBy: { createdAt: 'desc' }, take: 200, include: { statusChanges: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { actor: { select: { name: true } } } } } }); }
  /** The header bell: how many product requests are still New. */
  @RequirePermission(P.REQUEST_MANAGE) @Get('requests/products/new-count') async newProductRequests() { return { count: await this.db.productRequest.count({ where: { status: 'NEW' } }) }; }
  @RequirePermission(P.REQUEST_MANAGE) @Patch('requests/products/:id') async productRequestStatus(@Param('id') id: string, @ZBody(productRequestStatus) b: z.infer<typeof productRequestStatus>, @Req() req: AppRequest) {
    const r = await this.db.$transaction(async (tx) => {
      const before = await tx.productRequest.findUnique({ where: { id }, select: { status: true } });
      if (!before) throw new NotFoundException();
      if (before.status === b.status) throw new BadRequestException('The request already has that status');
      // The status guard makes a second Employee's stale change fail instead of overwriting the first.
      if (!(await tx.productRequest.updateMany({ where: { id, status: before.status }, data: { status: b.status } })).count) throw new ConflictException('The request was changed by someone else. Reload and try again.');
      await tx.productRequestStatusChange.create({ data: { requestId: id, fromStatus: before.status, toStatus: b.status, note: b.note, actorId: req.user!.id } });
      return { id, from: before.status, status: b.status };
    });
    await this.log(req, 'request.status', 'ProductRequest', id, { from: r.from, to: r.status, note: b.note });
    return { id, status: r.status };
  }
  @RequirePermission(P.REQUEST_MANAGE) @Get('reviews') reviews() { return this.db.productReview.findMany({ orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 200, include: { product: { select: { name: true, slug: true } } } }); }
  @RequirePermission(P.REQUEST_MANAGE) @Patch('reviews/:id') async moderate(@Param('id') id: string, @ZBody(reviewStatus) b: { status: 'APPROVED' | 'REJECTED' }, @Req() req: AppRequest) { const r = await this.db.productReview.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.aggregates.refreshReviews(r.productId); await this.redis.invalidate('products'); await this.log(req, 'review.moderate', 'ProductReview', id, b); return r; }

  /* ---------- settings, staff, audit ---------- */
  @RequirePermission(P.SETTINGS_EDIT) @Get('settings') settings() { return this.db.setting.findMany({ where: { NOT: { key: { startsWith: 'marketing.' } } } }); }
  @RequirePermission(P.SETTINGS_EDIT) @Put('settings/:key') async saveSetting(@Param('key') key: string, @ZBody(settingSchema) b: z.infer<typeof settingSchema>, @Req() req: AppRequest) {
    const [setting] = await this.writeSettings({ [key]: b.value }, req);
    return setting;
  }
  @RequirePermission(P.SETTINGS_EDIT) @Patch('settings') saveSettings(@ZBody(settingsPatch) patch: z.infer<typeof settingsPatch>, @Req() req: AppRequest) {
    return this.writeSettings(patch, req);
  }
  private async writeSettings(patch: z.infer<typeof settingsPatch>, req: AppRequest) {
    const entries = Object.entries(patch).map(([key, value]) => {
      if (!/^[a-z]+(\.[a-zA-Z]+)+$/.test(key)) throw new BadRequestException('Invalid setting key');
      if (key === CUTOFF_KEY) throw new ForbiddenException('The daily cutoff has its own page and only a Super Admin can change it');
      if (key.startsWith('marketing.')) throw new ForbiddenException('Update marketing and tracking settings via the Marketing panel');
      const list = choiceSchemas.get(key)?.safeParse(value);
      if (list && !list.success) throw new BadRequestException({ message: 'Validation failed', errors: [{ path: key, message: list.error.issues[0].message }] });
      if (key.startsWith('customers.')) this.customers.checkThreshold(key, value);
      if (key.startsWith('dashboard.')) DashboardService.checkThreshold(key, value);
      if (key.startsWith('sms.template.')) {
        const bad = checkOrderSmsTemplate(key, value);
        if (bad) throw new BadRequestException({ message: 'Validation failed', errors: [{ path: key, message: bad }] });
      }
      return { key, value: list?.data ?? value };
    });
    const saved = await this.db.$transaction(async (tx) => {
      // Serialize even disjoint threshold edits so retagging sees the complete committed rules.
      await tx.$executeRaw`LOCK TABLE "Setting" IN SHARE ROW EXCLUSIVE MODE`;
      const current = await tx.setting.findMany({ where: { key: { in: Object.keys(patch) } } });
      const rows = [];
      let retag = false;
      for (const { key, value } of entries) {
        const before = current.find((s) => s.key === key);
        if (before && isDeepStrictEqual(before.value, value)) { rows.push(before); continue; }
        const data = { value: value ?? Prisma.JsonNull };
        const row = await tx.setting.upsert({ where: { key }, create: { key, ...data }, update: data });
        await this.audit.log(req.user!.id, 'setting.update', 'Setting', key, before ?? null, row, req.ip, tx);
        rows.push(row);
        if (key.startsWith('customers.')) retag = true;
      }
      if (retag) await this.customers.retagAll(tx);
      return rows;
    });
    await this.redis.invalidate('content', 'dashboard');
    return saved;
  }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Get('staff') async staff() { return (await this.db.user.findMany({ where: { isStaff: true }, select: staffSelect })).map(staffRecord); }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Get('roles') roles() { return this.db.role.findMany({ orderBy: [{ createdAt: 'asc' }, { name: 'asc' }], include: { permissions: { include: { permission: true } } } }); }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Post('roles') async createRole(@ZBody(roleSchema) b: z.infer<typeof roleSchema>, @Req() req: AppRequest) {
    const permissions = await this.db.permission.findMany({ where: { key: { in: b.permissions } } });
    const role = await this.db.role.create({ data: { name: b.name, description: b.description, permissions: { create: permissions.map((p) => ({ permissionId: p.id })) } } }).catch((e) => { throw dup(e); });
    await this.log(req, 'role.create', 'Role', role.id, b);
    return role;
  }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Put('roles/:id/permissions') async setPermissions(@Param('id') id: string, @ZBody(permissionSetSchema) b: z.infer<typeof permissionSetSchema>, @Req() req: AppRequest) {
    const role = await this.db.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException();
    if (role.name === 'ADMIN' && ALL_PERMISSIONS.some((p) => !b.permissions.includes(p))) throw new BadRequestException('Admin must hold every Permission');
    const permissions = await this.db.permission.findMany({ where: { key: { in: b.permissions } } });
    await this.db.$transaction([this.db.rolePermission.deleteMany({ where: { roleId: id } }), this.db.rolePermission.createMany({ data: permissions.map((p) => ({ roleId: id, permissionId: p.id })) })]);
    await this.log(req, 'role.permissions', 'Role', id, b);
    return { ok: true };
  }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Get('staff/:id') async employee(@Param('id') id: string) {
    const user = await this.db.user.findFirst({ where: { id, isStaff: true }, select: staffSelect });
    if (!user) throw new NotFoundException();
    return staffRecord(user);
  }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Get('staff/:id/login-history') async loginHistory(@Param('id') id: string, @ZQuery(pageQuery) q: PageQuery) {
    await this.employee(id);
    const where = { userId: id };
    const [total, items] = await Promise.all([this.db.loginHistory.count({ where }), this.db.loginHistory.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.perPage, take: q.perPage })]);
    return this.list(total, items, q);
  }
  @RequirePermission(P.AUDIT_VIEW) @Get('staff/:id/audit') async employeeActions(@Param('id') id: string, @ZQuery(pageQuery) q: PageQuery) {
    await this.employee(id);
    const where = { actorId: id };
    const [total, items] = await Promise.all([this.db.auditLog.count({ where }), this.db.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.perPage, take: q.perPage })]);
    return this.list(total, items, q);
  }
  private async roleIds(names: string[]) { const r = await this.db.role.findMany({ where: { name: { in: names } } }); if (r.length !== new Set(names).size) throw new BadRequestException('Unknown role'); return r.map((x) => ({ roleId: x.id })); }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Post('staff') async createStaff(@ZBody(staffCreateSchema) b: z.infer<typeof staffCreateSchema>, @Req() req: AppRequest) {
    const roles = await this.roleIds(b.roles);
    const u = await this.db.user.create({ data: { name: b.name, email: b.email, phone: b.phone, joiningDate: new Date(b.joiningDate), status: b.status, passwordHash: await hashPassword(b.password), isStaff: true, roles: { create: roles } }, select: { id: true, email: true } }).catch((e) => { throw dup(e); });
    await this.log(req, 'staff.create', 'User', u.id, { email: u.email, phone: b.phone, joiningDate: b.joiningDate, status: b.status ?? 'ACTIVE', roles: b.roles });
    return u;
  }
  @RequirePermission(P.EMPLOYEE_MANAGE) @Put('staff/:id') async updateStaff(@Param('id') id: string, @ZBody(staffUpdateSchema) b: z.infer<typeof staffUpdateSchema>, @Req() req: AppRequest) {
    if (id === req.user!.id) throw new BadRequestException('You cannot change your own access');
    const roles = await this.roleIds(b.roles);
    await this.db.$transaction(async (tx) => {
      // Serialize access changes so two concurrent demotions cannot remove the final active Admin.
      await tx.$queryRaw`SELECT id FROM "Role" WHERE name = 'ADMIN' FOR UPDATE`;
      const u = await tx.user.findFirst({ where: { id, isStaff: true }, include: { roles: { include: { role: true } } } });
      if (!u) throw new NotFoundException();
      if (u.status === 'ACTIVE' && u.roles.some((r) => r.role.name === 'ADMIN') && (b.status === 'DISABLED' || !b.roles.includes('ADMIN'))) {
        const others = await tx.user.count({ where: { id: { not: id }, isStaff: true, status: 'ACTIVE', roles: { some: { role: { name: 'ADMIN' } } } } });
        if (!others) throw new BadRequestException('Cannot remove the last active Admin');
      }
      await tx.userRole.deleteMany({ where: { userId: id } });
      await tx.user.update({ where: { id }, data: { phone: b.phone, joiningDate: b.joiningDate ? new Date(b.joiningDate) : undefined, status: b.status, roles: { create: roles } } });
      if (b.status === 'DISABLED') await tx.session.deleteMany({ where: { userId: id } });
    });
    await this.log(req, 'staff.update', 'User', id, b);
    return { ok: true };
  }
  @RequirePermission(P.AUDIT_VIEW) @Get('audit') async auditLog(@ZQuery(pageQuery) q: PageQuery) {
    const [total, items] = await Promise.all([this.db.auditLog.count(), this.db.auditLog.findMany({ orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.perPage, take: q.perPage, include: { actor: { select: { name: true, email: true } } } })]);
    return this.list(total, items, q);
  }
}
