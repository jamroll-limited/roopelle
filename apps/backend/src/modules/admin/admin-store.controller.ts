import { BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { bannerInputSchema, couponInputSchema, emailSchema, homepageSectionInputSchema, orderStatusUpdateSchema, packagingInputSchema, passwordSchema, PERMISSIONS as P, shipmentInputSchema, shippingMethodInputSchema, shippingZoneInputSchema, slugSchema } from "@roopelle/shared";
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { StorageService } from '../../infra/storage.service.js';
import { hashPassword } from '../auth/auth.service.js';
import { AggregateService } from '../catalog/aggregate.service.js';
import { imageUpload } from '../content/content.controller.js';
import { orderInclude, OrdersService, orderNumber } from '../orders/orders.service.js';
import { dup, pageQuery, type PageQuery } from './admin-catalog.controller.js';
import { cleanHtml } from './products.service.js';

const noteSchema = z.object({ body: z.string().trim().min(1).max(2000) });
const pageSchema = z.object({ slug: slugSchema, title: z.string().trim().min(1).max(200), content: z.string().max(200_000), seoTitle: z.string().max(200).nullish(), seoDescription: z.string().max(400).nullish(), isPublished: z.boolean().default(true) });
const settingSchema = z.object({ value: z.json() });
const staffSchema = z.object({ name: z.string().trim().min(2).max(120), email: emailSchema, password: passwordSchema, roles: z.array(z.string()).min(1) });
const rolesSchema = z.object({ roles: z.array(z.string()).min(1), status: z.enum(['ACTIVE', 'DISABLED']).optional() });
const statusSchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) });
const requestStatus = z.object({ status: z.enum(['NEW', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']), staffNote: z.string().max(2000).optional() });
const reviewStatus = z.object({ status: z.enum(['APPROVED', 'REJECTED']) });
const orderSchema = z.object({ ids: z.array(z.string()).min(1).max(100) });
const promotionSchema = z.object({ name: z.string().trim().min(1).max(120), slug: slugSchema, description: z.string().max(500).nullish(), startsAt: z.coerce.date().nullish(), endsAt: z.coerce.date().nullish(), isActive: z.boolean().default(true), productIds: z.array(z.string()).max(500).default([]) });

@Controller('admin')
export class AdminStoreController {
  constructor(private readonly db: PrismaService, private readonly orders: OrdersService, private readonly audit: AuditService, private readonly redis: RedisService, private readonly storage: StorageService, private readonly aggregates: AggregateService) {}
  private log(req: AppRequest, action: string, type: string, id: string | null, after?: unknown) { return this.audit.log(req.user!.id, action, type, id, undefined, after, req.ip); }
  private list<T>(total: number, items: T[], q: PageQuery) { return { items, total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage) }; }

  /* ---------- dashboard ---------- */
  @RequirePermission(P.ORDER_READ) @Get('dashboard') async dashboard() {
    const recent = await this.db.order.findMany({ orderBy: { placedAt: 'desc' }, take: 8, select: { id: true, number: true, status: true, grandTotal: true, placedAt: true } });
    return { recentOrders: recent.map((o) => ({ ...o, orderNumber: orderNumber(o.number) })) };
  }

  /* ---------- orders ---------- */
  @RequirePermission(P.ORDER_READ) @Get('orders/:id') async order(@Param('id') id: string) {
    const o = await this.db.order.findUnique({ where: { id }, omit: { accessTokenHash: true, ip: true, userAgent: true }, include: { ...orderInclude, statusHistory: { orderBy: { createdAt: 'asc' } }, notes: { orderBy: { createdAt: 'desc' } } } });
    if (!o) throw new NotFoundException();
    return { ...o, orderNumber: orderNumber(o.number) };
  }
  @RequirePermission(P.ORDER_WRITE) @Patch('orders/:id/status') async status(@Param('id') id: string, @ZBody(orderStatusUpdateSchema) b: z.infer<typeof orderStatusUpdateSchema>, @Req() req: AppRequest) {
    if (b.status === 'REFUNDED' && !req.user!.permissions.includes(P.ORDER_REFUND)) throw new ForbiddenException('You do not have permission to refund orders');
    const before = await this.db.order.findUnique({ where: { id }, select: { status: true } });
    const o = await this.orders.transition(id, b.status, req.user!.id, b.note, b.notifyCustomer);
    await this.audit.log(req.user!.id, 'order.status', 'Order', id, before, { status: o.status }, req.ip);
    return { id: o.id, status: o.status, paymentStatus: o.paymentStatus };
  }
  @RequirePermission(P.ORDER_WRITE) @Post('orders/:id/notes') note(@Param('id') id: string, @ZBody(noteSchema) b: { body: string }, @Req() req: AppRequest) { return this.db.orderNote.create({ data: { orderId: id, body: b.body, authorId: req.user!.id } }).catch((e) => { throw dup(e); }); }
  @RequirePermission(P.ORDER_WRITE) @Post('orders/:id/shipments') async shipment(@Param('id') id: string, @ZBody(shipmentInputSchema) b: z.infer<typeof shipmentInputSchema>, @Req() req: AppRequest) {
    const { notifyCustomer, ...d } = b;
    const s = await this.db.shipment.create({ data: { orderId: id, ...d, status: 'IN_TRANSIT', shippedAt: new Date(), events: { create: { status: 'IN_TRANSIT', description: `Handed to ${b.carrier}` } } } }).catch((e) => { throw dup(e); });
    await this.log(req, 'order.shipment', 'Order', id, s);
    if (notifyCustomer) await this.orders.sendShipmentEmail(s);
    return s;
  }

  /* ---------- customers ---------- */
  @RequirePermission(P.CUSTOMER_READ) @Get('customers') async customers(@ZQuery(pageQuery) q: PageQuery) {
    const where: Prisma.UserWhereInput = { isStaff: false, ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { email: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q } }] } : {}) };
    const [total, items] = await Promise.all([this.db.user.count({ where }), this.db.user.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.perPage, take: q.perPage, select: { id: true, name: true, email: true, phone: true, status: true, createdAt: true, _count: { select: { orders: true } } } })]);
    return this.list(total, items, q);
  }
  @RequirePermission(P.CUSTOMER_READ) @Get('customers/:id') async customer(@Param('id') id: string) {
    const u = await this.db.user.findFirst({ where: { id, isStaff: false }, select: { id: true, name: true, email: true, phone: true, status: true, createdAt: true, lastLoginAt: true, addresses: true, orders: { orderBy: { placedAt: 'desc' }, take: 50, select: { id: true, number: true, status: true, grandTotal: true, placedAt: true } } } });
    if (!u) throw new NotFoundException();
    return u;
  }
  @RequirePermission(P.CUSTOMER_WRITE) @Patch('customers/:id') async customerStatus(@Param('id') id: string, @ZBody(statusSchema) b: { status: 'ACTIVE' | 'DISABLED' }, @Req() req: AppRequest) {
    const r = await this.db.user.updateMany({ where: { id, isStaff: false }, data: b });
    if (!r.count) throw new NotFoundException();
    if (b.status === 'DISABLED') await this.db.session.deleteMany({ where: { userId: id } });
    await this.log(req, 'customer.status', 'User', id, b);
    return b;
  }

  /* ---------- coupons & promotions ---------- */
  @RequirePermission(P.PROMOTION_WRITE) @Get('coupons') coupons() { return this.db.coupon.findMany({ orderBy: { createdAt: 'desc' } }); }
  @RequirePermission(P.PROMOTION_WRITE) @Post('coupons') async createCoupon(@ZBody(couponInputSchema) b: z.infer<typeof couponInputSchema>, @Req() req: AppRequest) { const c = await this.db.coupon.create({ data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'coupon.create', 'Coupon', c.id, c); return c; }
  @RequirePermission(P.PROMOTION_WRITE) @Put('coupons/:id') async updateCoupon(@Param('id') id: string, @ZBody(couponInputSchema) b: z.infer<typeof couponInputSchema>, @Req() req: AppRequest) { const c = await this.db.coupon.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'coupon.update', 'Coupon', id, c); return c; }
  @RequirePermission(P.PROMOTION_WRITE) @HttpCode(204) @Delete('coupons/:id') async deleteCoupon(@Param('id') id: string, @Req() req: AppRequest) {
    if (await this.db.couponUsage.count({ where: { couponId: id } })) await this.db.coupon.update({ where: { id }, data: { isActive: false } });
    else await this.db.coupon.deleteMany({ where: { id } });
    await this.log(req, 'coupon.delete', 'Coupon', id);
  }
  @RequirePermission(P.PROMOTION_WRITE) @Get('promotions') promotions() { return this.db.promotion.findMany({ orderBy: { createdAt: 'desc' }, include: { products: { orderBy: { position: 'asc' }, include: { product: { select: { id: true, name: true } } } } } }); }
  @RequirePermission(P.PROMOTION_WRITE) @Post('promotions') createPromotion(@ZBody(promotionSchema) b: z.infer<typeof promotionSchema>, @Req() req: AppRequest) { return this.savePromotion(null, b, req); }
  @RequirePermission(P.PROMOTION_WRITE) @Put('promotions/:id') updatePromotion(@Param('id') id: string, @ZBody(promotionSchema) b: z.infer<typeof promotionSchema>, @Req() req: AppRequest) { return this.savePromotion(id, b, req); }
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

  /* ---------- shipping ---------- */
  @RequirePermission(P.SETTINGS_WRITE) @Get('shipping/zones') zones() { return this.db.shippingZone.findMany({ orderBy: { sortOrder: 'asc' }, include: { methods: { orderBy: { sortOrder: 'asc' } } } }); }
  @RequirePermission(P.SETTINGS_WRITE) @Post('shipping/zones') async createZone(@ZBody(shippingZoneInputSchema) b: z.infer<typeof shippingZoneInputSchema>, @Req() req: AppRequest) { const z1 = await this.db.shippingZone.create({ data: b }); await this.log(req, 'shipping.zone.create', 'ShippingZone', z1.id, z1); return z1; }
  @RequirePermission(P.SETTINGS_WRITE) @Put('shipping/zones/:id') async updateZone(@Param('id') id: string, @ZBody(shippingZoneInputSchema) b: z.infer<typeof shippingZoneInputSchema>, @Req() req: AppRequest) { const z1 = await this.db.shippingZone.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'shipping.zone.update', 'ShippingZone', id, z1); return z1; }
  @RequirePermission(P.SETTINGS_WRITE) @Post('shipping/methods') async createMethod(@ZBody(shippingMethodInputSchema) b: z.infer<typeof shippingMethodInputSchema>, @Req() req: AppRequest) { const m = await this.db.shippingMethod.create({ data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'shipping.method.create', 'ShippingMethod', m.id, m); return m; }
  @RequirePermission(P.SETTINGS_WRITE) @Put('shipping/methods/:id') async updateMethod(@Param('id') id: string, @ZBody(shippingMethodInputSchema) b: z.infer<typeof shippingMethodInputSchema>, @Req() req: AppRequest) { const m = await this.db.shippingMethod.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'shipping.method.update', 'ShippingMethod', id, m); return m; }

  @RequirePermission(P.SETTINGS_WRITE) @Get('packaging') packaging() { return this.db.packagingOption.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }); }
  @RequirePermission(P.SETTINGS_WRITE) @Post('packaging') async createPackaging(@ZBody(packagingInputSchema) b: z.infer<typeof packagingInputSchema>, @Req() req: AppRequest) { const x = await this.db.packagingOption.create({ data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'packaging.create', 'PackagingOption', x.id, x); return x; }
  @RequirePermission(P.SETTINGS_WRITE) @Put('packaging/:id') async updatePackaging(@Param('id') id: string, @ZBody(packagingInputSchema) b: z.infer<typeof packagingInputSchema>, @Req() req: AppRequest) { const x = await this.db.packagingOption.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.log(req, 'packaging.update', 'PackagingOption', id, x); return x; }
  @RequirePermission(P.SETTINGS_WRITE) @HttpCode(204) @Delete('packaging/:id') async deletePackaging(@Param('id') id: string, @Req() req: AppRequest) { await this.db.packagingOption.deleteMany({ where: { id } }); await this.log(req, 'packaging.delete', 'PackagingOption', id); }

  /* ---------- content ---------- */
  @RequirePermission(P.CONTENT_WRITE) @Get('homepage') sections() { return this.db.homepageSection.findMany({ orderBy: { position: 'asc' } }); }
  @RequirePermission(P.CONTENT_WRITE) @Post('homepage') async createSection(@ZBody(homepageSectionInputSchema) b: z.infer<typeof homepageSectionInputSchema>, @Req() req: AppRequest) { const s = await this.db.homepageSection.create({ data: b }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'homepage.create', s.id); return s; }
  @RequirePermission(P.CONTENT_WRITE) @Put('homepage/:id') async updateSection(@Param('id') id: string, @ZBody(homepageSectionInputSchema) b: z.infer<typeof homepageSectionInputSchema>, @Req() req: AppRequest) { const s = await this.db.homepageSection.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'homepage.update', id); return s; }
  @RequirePermission(P.CONTENT_WRITE) @HttpCode(204) @Delete('homepage/:id') async deleteSection(@Param('id') id: string, @Req() req: AppRequest) { await this.db.homepageSection.deleteMany({ where: { id } }); await this.contentChanged(req, 'homepage.delete', id); }
  @RequirePermission(P.CONTENT_WRITE) @HttpCode(204) @Post('homepage/reorder') async reorder(@ZBody(orderSchema) b: { ids: string[] }, @Req() req: AppRequest) { await this.db.$transaction(b.ids.map((id, position) => this.db.homepageSection.updateMany({ where: { id }, data: { position } }))); await this.contentChanged(req, 'homepage.reorder', null); }
  @RequirePermission(P.CONTENT_WRITE) @Get('banners') banners() { return this.db.banner.findMany({ orderBy: [{ placement: 'asc' }, { position: 'asc' }] }); }
  @RequirePermission(P.CONTENT_WRITE) @Post('banners') async createBanner(@ZBody(bannerInputSchema) b: z.infer<typeof bannerInputSchema>, @Req() req: AppRequest) { const x = await this.db.banner.create({ data: b }); await this.contentChanged(req, 'banner.create', x.id); return x; }
  @RequirePermission(P.CONTENT_WRITE) @Put('banners/:id') async updateBanner(@Param('id') id: string, @ZBody(bannerInputSchema) b: z.infer<typeof bannerInputSchema>, @Req() req: AppRequest) { const x = await this.db.banner.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'banner.update', id); return x; }
  @RequirePermission(P.CONTENT_WRITE) @HttpCode(204) @Delete('banners/:id') async deleteBanner(@Param('id') id: string, @Req() req: AppRequest) { await this.db.banner.deleteMany({ where: { id } }); await this.contentChanged(req, 'banner.delete', id); }
  @RequirePermission(P.CONTENT_WRITE) @Post('media') @UseInterceptors(imageUpload()) async media(@Req() req: AppRequest, @UploadedFile() f?: Express.Multer.File) {
    if (!f) throw new BadRequestException('No image uploaded');
    const s = await this.storage.putImage(f.buffer, 'content', 2560);
    return this.db.mediaAsset.create({ data: { ...s, folder: 'content', createdById: req.user!.id } });
  }
  @RequirePermission(P.CONTENT_WRITE) @Get('pages') pages() { return this.db.page.findMany({ orderBy: { slug: 'asc' } }); }
  @RequirePermission(P.CONTENT_WRITE) @Post('pages') async createPage(@ZBody(pageSchema) b: z.infer<typeof pageSchema>, @Req() req: AppRequest) { const p = await this.db.page.create({ data: { ...b, content: cleanHtml(b.content) ?? '' } }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'page.create', p.id); return p; }
  @RequirePermission(P.CONTENT_WRITE) @Put('pages/:id') async updatePage(@Param('id') id: string, @ZBody(pageSchema) b: z.infer<typeof pageSchema>, @Req() req: AppRequest) { const p = await this.db.page.update({ where: { id }, data: { ...b, content: cleanHtml(b.content) ?? '' } }).catch((e) => { throw dup(e); }); await this.contentChanged(req, 'page.update', id); return p; }
  private async contentChanged(req: AppRequest, action: string, id: string | null) { await this.log(req, action, 'Content', id); await this.redis.invalidate('content'); }

  /* ---------- requests & reviews ---------- */
  @RequirePermission(P.REQUEST_MANAGE) @Get('requests/contact') contacts() { return this.db.contactRequest.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }); }
  @RequirePermission(P.REQUEST_MANAGE) @Patch('requests/contact/:id') contactStatus(@Param('id') id: string, @ZBody(requestStatus) b: z.infer<typeof requestStatus>) { return this.db.contactRequest.update({ where: { id }, data: { status: b.status } }).catch((e) => { throw dup(e); }); }
  @RequirePermission(P.REQUEST_MANAGE) @Get('requests/products') productRequests() { return this.db.productRequest.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }); }
  @RequirePermission(P.REQUEST_MANAGE) @Patch('requests/products/:id') productRequestStatus(@Param('id') id: string, @ZBody(requestStatus) b: z.infer<typeof requestStatus>) { return this.db.productRequest.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); }
  @RequirePermission(P.REQUEST_MANAGE) @Get('reviews') reviews() { return this.db.productReview.findMany({ orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 200, include: { product: { select: { name: true, slug: true } } } }); }
  @RequirePermission(P.REQUEST_MANAGE) @Patch('reviews/:id') async moderate(@Param('id') id: string, @ZBody(reviewStatus) b: { status: 'APPROVED' | 'REJECTED' }, @Req() req: AppRequest) { const r = await this.db.productReview.update({ where: { id }, data: b }).catch((e) => { throw dup(e); }); await this.aggregates.refreshReviews(r.productId); await this.redis.invalidate('products'); await this.log(req, 'review.moderate', 'ProductReview', id, b); return r; }

  /* ---------- settings, staff, audit ---------- */
  @RequirePermission(P.SETTINGS_WRITE) @Get('settings') settings() { return this.db.setting.findMany(); }
  @RequirePermission(P.SETTINGS_WRITE) @Put('settings/:key') async saveSetting(@Param('key') key: string, @ZBody(settingSchema) b: { value: Prisma.InputJsonValue }, @Req() req: AppRequest) {
    if (!/^[a-z]+(\.[a-zA-Z]+)+$/.test(key)) throw new BadRequestException('Invalid setting key');
    const before = await this.db.setting.findUnique({ where: { key } });
    const s = await this.db.setting.upsert({ where: { key }, create: { key, value: b.value }, update: { value: b.value } });
    await this.audit.log(req.user!.id, 'setting.update', 'Setting', key, before, s, req.ip); await this.redis.invalidate('content');
    return s;
  }
  @RequirePermission(P.STAFF_MANAGE) @Get('staff') staff() { return this.db.user.findMany({ where: { isStaff: true }, select: { id: true, name: true, email: true, status: true, lastLoginAt: true, roles: { select: { role: { select: { name: true } } } } } }); }
  @RequirePermission(P.STAFF_MANAGE) @Get('roles') roles() { return this.db.role.findMany({ include: { permissions: { include: { permission: true } } } }); }
  private async roleIds(names: string[]) { const r = await this.db.role.findMany({ where: { name: { in: names } } }); if (r.length !== new Set(names).size) throw new BadRequestException('Unknown role'); return r.map((x) => ({ roleId: x.id })); }
  @RequirePermission(P.STAFF_MANAGE) @Post('staff') async createStaff(@ZBody(staffSchema) b: z.infer<typeof staffSchema>, @Req() req: AppRequest) {
    const roles = await this.roleIds(b.roles);
    const u = await this.db.user.create({ data: { name: b.name, email: b.email, passwordHash: await hashPassword(b.password), isStaff: true, roles: { create: roles } }, select: { id: true, email: true } }).catch((e) => { throw dup(e); });
    await this.log(req, 'staff.create', 'User', u.id, { email: u.email, roles: b.roles });
    return u;
  }
  @RequirePermission(P.STAFF_MANAGE) @Put('staff/:id') async updateStaff(@Param('id') id: string, @ZBody(rolesSchema) b: z.infer<typeof rolesSchema>, @Req() req: AppRequest) {
    if (id === req.user!.id) throw new BadRequestException('You cannot change your own access');
    const roles = await this.roleIds(b.roles);
    const u = await this.db.user.findFirst({ where: { id, isStaff: true } });
    if (!u) throw new NotFoundException();
    await this.db.$transaction([this.db.userRole.deleteMany({ where: { userId: id } }), this.db.user.update({ where: { id }, data: { status: b.status, roles: { create: roles } } }), ...(b.status === 'DISABLED' ? [this.db.session.deleteMany({ where: { userId: id } })] : [])]);
    await this.log(req, 'staff.update', 'User', id, b);
    return { ok: true };
  }
  @RequirePermission(P.AUDIT_VIEW) @Get('audit') async auditLog(@ZQuery(pageQuery) q: PageQuery) {
    const [total, items] = await Promise.all([this.db.auditLog.count(), this.db.auditLog.findMany({ orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.perPage, take: q.perPage, include: { actor: { select: { name: true, email: true } } } })]);
    return this.list(total, items, q);
  }
}
