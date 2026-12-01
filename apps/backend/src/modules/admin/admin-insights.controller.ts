import { BadRequestException, Controller, HttpException, Get, HttpCode, NotFoundException, Param, Post, Put, Req, Res } from '@nestjs/common';
import { courierInputSchema, ORDER_STATUSES, PAYMENT_STATUSES, PERMISSIONS as P } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { config } from '../../config.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { orderNumber, OrdersService } from '../orders/orders.service.js';
import { pageQuery } from './admin-catalog.controller.js';

const COUNTED = Prisma.sql`o.status NOT IN ('CANCELLED','FAILED','REFUNDED','AWAITING_PAYMENT')`;
export const ORDER_GROUPS = { pending: ['PENDING', 'AWAITING_PAYMENT'], processing: ['PROCESSING', 'CONFIRMED', 'PACKED', 'SHIPPED'], complete: ['DELIVERED'], cancelled: ['CANCELLED', 'FAILED', 'REFUNDED'] } as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)));
const money = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/);
/** Unknown filter values are ignored, so an old or edited link still opens. */
const orderQuery = pageQuery.extend({ status: z.enum(ORDER_STATUSES).optional().catch(undefined), group: z.enum(['pending', 'processing', 'preparing', 'complete', 'cancelled']).optional().catch(undefined), payment: z.enum(PAYMENT_STATUSES).optional().catch(undefined), courier: z.string().trim().max(80).optional(), from: day.optional().catch(undefined), to: day.optional().catch(undefined), min: money.optional().catch(undefined), max: money.optional().catch(undefined) });
type OrderQuery = z.infer<typeof orderQuery>;
const rangeQuery = z.object({ range: z.enum(['all', 'today', 'week', 'month']).default('all') });
const topQuery = rangeQuery.extend({ by: z.enum(['category', 'brand', 'product']) });
const salesQuery = z.object({ range: z.enum(['year', 'month']).default('year') });
const bulkSchema = z.object({ ids: z.array(z.string().max(64)).min(1).max(100), status: z.enum(ORDER_STATUSES).optional(), carrier: z.string().trim().min(1).max(80).optional(), notifyCustomer: z.boolean().default(false) }).refine((b) => !!b.status !== !!b.carrier, 'Choose a status or a courier');
export interface Success { total: number; delivered: number; rate: number; last: boolean[]; trend: 'up' | 'down' | 'same' }
const CLOSED = ['DELIVERED', 'CANCELLED', 'REFUNDED', 'FAILED'];

@Controller('admin')
export class AdminInsightsController {
  constructor(private readonly db: PrismaService, private readonly orders: OrdersService, private readonly audit: AuditService) {}

  /** Start of a period in Bangladesh time. */
  private since(range: 'all' | 'today' | 'week' | 'month') {
    return range === 'all' ? Prisma.sql`TRUE` : Prisma.sql`o."placedAt" >= (date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') - make_interval(days => ${{ today: 0, week: 6, month: 29 }[range]}::int)) AT TIME ZONE 'Asia/Dhaka'`;
  }

  /* ---------- dashboard ---------- */
  @RequirePermission(P.REPORT_VIEW) @Get('dashboard/sales') async sales(@ZQuery(salesQuery) { range }: z.infer<typeof salesQuery>) {
    const unit = range === 'year' ? Prisma.sql`'month'` : Prisma.sql`'day'`; const now = Prisma.sql`(now() AT TIME ZONE 'Asia/Dhaka')`;
    const start = range === 'year' ? Prisma.sql`date_trunc('year', ${now})` : Prisma.sql`date_trunc('day', ${now}) - interval '29 days'`;
    const end = range === 'year' ? Prisma.sql`date_trunc('year', ${now}) + interval '11 months'` : Prisma.sql`date_trunc('day', ${now})`;
    const back = range === 'year' ? Prisma.sql`interval '1 year'` : Prisma.sql`interval '30 days'`; const step = range === 'year' ? Prisma.sql`interval '1 month'` : Prisma.sql`interval '1 day'`;
    const points = await this.db.$queryRaw<{ date: string; future: boolean; revenue: string; orders: number; previous: string }[]>(Prisma.sql`
      WITH s AS (SELECT date_trunc(${unit}, o."placedAt" AT TIME ZONE 'Asia/Dhaka') AS d, sum(o."grandTotal") AS r, count(*)::int AS n FROM "Order" o WHERE ${COUNTED} GROUP BY 1)
      SELECT to_char(g, 'YYYY-MM-DD') AS date, g > ${now} AS future, coalesce(a.r, 0)::text AS revenue, coalesce(a.n, 0) AS orders, coalesce(b.r, 0)::text AS previous
      FROM generate_series(${start}, ${end}, ${step}) g LEFT JOIN s a ON a.d = g LEFT JOIN s b ON b.d = g - ${back} ORDER BY g`);
    // The earlier period is cut at the same moment, so a part of this year is never compared with all of last year.
    const [{ total: previousTotal }] = await this.db.$queryRaw<{ total: string }[]>(Prisma.sql`SELECT coalesce(sum(o."grandTotal"), 0)::text AS total FROM "Order" o WHERE ${COUNTED} AND o."placedAt" AT TIME ZONE 'Asia/Dhaka' >= ${start} - ${back} AND o."placedAt" AT TIME ZONE 'Asia/Dhaka' <= ${now} - ${back}`);
    return { range, total: points.reduce((n, p) => n.plus(p.revenue), new Prisma.Decimal(0)).toFixed(2), previousTotal, points };
  }
  @RequirePermission(P.DASHBOARD_VIEW) @Get('dashboard/status') async statuses(@ZQuery(rangeQuery) { range }: z.infer<typeof rangeQuery>) {
    const rows = await this.db.$queryRaw<{ status: string; n: number }[]>(Prisma.sql`SELECT o.status::text AS status, count(*)::int AS n FROM "Order" o WHERE ${this.since(range)} GROUP BY 1`);
    const n = (...s: string[]) => rows.filter((r) => s.includes(r.status)).reduce((x, r) => x + r.n, 0);
    return { total: rows.reduce((x, r) => x + r.n, 0), pending: n('PENDING', 'AWAITING_PAYMENT'), processing: n('PROCESSING', 'CONFIRMED', 'PACKED'), shipped: n('SHIPPED'), delivered: n('DELIVERED'), cancelled: n('CANCELLED', 'FAILED', 'REFUNDED') };
  }
  @RequirePermission(P.REPORT_VIEW) @Get('dashboard/top') top(@ZQuery(topQuery) { by, range }: z.infer<typeof topQuery>) {
    const where = Prisma.sql`WHERE ${COUNTED} AND ${this.since(range)}`;
    if (by === 'category') return this.db.$queryRaw(Prisma.sql`SELECT c.id, c.name, c."imageUrl" AS image, sum(i.quantity)::int AS quantity, sum(i."lineTotal")::text AS revenue FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId" JOIN "ProductCategory" pc ON pc."productId" = i."productId" AND pc."isPrimary" JOIN "Category" c ON c.id = pc."categoryId" ${where} GROUP BY c.id ORDER BY sum(i."lineTotal") DESC, c.name LIMIT 5`);
    if (by === 'brand') return this.db.$queryRaw(Prisma.sql`SELECT b.id, b.name, b."logoUrl" AS image, sum(i.quantity)::int AS quantity, sum(i."lineTotal")::text AS revenue FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId" JOIN "Product" p ON p.id = i."productId" JOIN "Brand" b ON b.id = p."brandId" ${where} GROUP BY b.id ORDER BY sum(i."lineTotal") DESC, b.name LIMIT 5`);
    return this.db.$queryRaw(Prisma.sql`SELECT i."productId" AS id, max(i."productName") AS name, (SELECT url FROM "ProductImage" m WHERE m."productId" = i."productId" ORDER BY m.position LIMIT 1) AS image, sum(i.quantity)::int AS quantity, sum(i."lineTotal")::text AS revenue FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId" ${where} GROUP BY i."productId", (CASE WHEN i."productId" IS NULL THEN i."productName" END) ORDER BY sum(i."lineTotal") DESC LIMIT 6`);
  }
  /** Figures for the cards and the bell. Each part appears only for staff who may open that area. */
  @RequirePermission(P.DASHBOARD_VIEW) @Get('overview') async overview(@Req() req: AppRequest) {
    const can = (p: string) => (req.user!.permissions as string[]).includes(p); const when = <T>(p: string, f: () => Promise<T>) => (can(p) ? f() : Promise.resolve(null)); const month = new Date(Date.now() - 30 * 86_400_000);
    const [customers, newCustomers, topCustomers, products, drafts, categories, menu, brands, featured, pay, rating, pending, low, contact, wanted, reviews] = await Promise.all([
      this.db.user.count({ where: { isStaff: false } }), this.db.user.count({ where: { isStaff: false, createdAt: { gte: month } } }),
      when(P.CUSTOMER_READ, () => this.db.$queryRaw<{ name: string; orders: number }[]>(Prisma.sql`SELECT max(a."fullName") AS name, count(*)::int AS orders FROM "Order" o JOIN "OrderAddress" a ON a."orderId" = o.id AND a.type = 'SHIPPING' WHERE ${COUNTED} GROUP BY o.phone ORDER BY sum(o."grandTotal") DESC LIMIT 5`)),
      this.db.product.count({ where: { deletedAt: null, status: 'ACTIVE' } }), this.db.product.count({ where: { deletedAt: null, status: 'DRAFT' } }),
      this.db.category.count(), this.db.category.count({ where: { showInMenu: true, isActive: true } }), this.db.brand.count(), this.db.brand.count({ where: { isFeatured: true } }),
      when(P.REPORT_VIEW, () => this.db.$queryRaw<{ method: string; revenue: string; orders: number }[]>(Prisma.sql`SELECT o."paymentMethod" AS method, sum(o."grandTotal")::text AS revenue, count(*)::int AS orders FROM "Order" o WHERE ${COUNTED} GROUP BY 1 ORDER BY sum(o."grandTotal") DESC`)),
      this.db.productReview.aggregate({ where: { status: 'APPROVED' }, _avg: { rating: true }, _count: true }),
      when(P.ORDER_READ, () => this.db.order.count({ where: { status: 'PENDING' } })),
      when(P.PRODUCT_READ, async () => (await this.db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM "Inventory" i JOIN "ProductVariant" v ON v.id = i."variantId" AND v."isActive" JOIN "Product" p ON p.id = v."productId" AND p.status = 'ACTIVE' AND p."deletedAt" IS NULL WHERE i."trackInventory" AND i.quantity <= coalesce(i."lowStockThreshold", 5)`))[0].n),
      when(P.REQUEST_MANAGE, () => this.db.contactRequest.count({ where: { status: 'NEW' } })), when(P.REQUEST_MANAGE, () => this.db.productRequest.count({ where: { status: 'NEW' } })), when(P.REQUEST_MANAGE, () => this.db.productReview.count({ where: { status: 'PENDING' } })),
    ]);
    return { customers: { total: customers, recent: newCustomers, top: topCustomers }, products: { active: products, drafts }, categories: { total: categories, inMenu: menu }, brands: { total: brands, featured }, payments: pay, rating: { average: rating._avg.rating, count: rating._count }, todo: { pendingOrders: pending, lowStock: low, requests: contact === null ? null : contact + (wanted ?? 0), reviews }, emailReady: can(P.SETTINGS_WRITE) ? config.MAIL_DRIVER === 'smtp' : true };
  }

  /* ---------- orders ---------- */
  private where(q: OrderQuery): Prisma.OrderWhereInput {
    const n = q.q ? this.orders.parseNumber(q.q) : -1; const at = (d: string, end = false) => new Date(new Date(`${d}T00:00:00+06:00`).getTime() + (end ? 86_400_000 : 0));
    return { AND: [
      q.status ? { status: q.status } : {}, q.group ? { status: { in: q.group === 'preparing' ? ['PROCESSING', 'CONFIRMED', 'PACKED'] : [...ORDER_GROUPS[q.group]] } } : {}, q.payment ? { paymentStatus: q.payment } : {},
      q.courier === 'none' ? { shipments: { none: {} } } : q.courier ? { shipments: { some: { carrier: { equals: q.courier, mode: 'insensitive' } } } } : {},
      q.from ? { placedAt: { gte: at(q.from) } } : {}, q.to ? { placedAt: { lt: at(q.to, true) } } : {}, q.min ? { grandTotal: { gte: q.min } } : {}, q.max ? { grandTotal: { lte: q.max } } : {},
      q.q ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q.replace(/[\s-]/g, '').replace(/^\+?88(?=01)/, '') } }, { addresses: { some: { type: 'SHIPPING', fullName: { contains: q.q, mode: 'insensitive' } } } }, ...(n > 0 ? [{ number: n }] : [])] } : {},
    ] };
  }
  /** Delivered against cancelled or returned orders of the same phone number, in this store. Online orders that were never paid do not count. */
  private async success(phones: string[]): Promise<Map<string, Success>> {
    if (!phones.length) return new Map();
    const rows = await this.db.$queryRaw<{ phone: string; total: number; ok: number; last: boolean[] }[]>(Prisma.sql`
      WITH f AS (SELECT phone, status = 'DELIVERED' AS ok, row_number() OVER (PARTITION BY phone ORDER BY "placedAt" DESC) AS rn FROM "Order" WHERE phone IN (${Prisma.join([...new Set(phones)])}) AND status IN ('DELIVERED','CANCELLED','REFUNDED') AND ("paymentMethod" = 'cod' OR "paymentStatus" IN ('PAID','REFUNDED','PARTIALLY_REFUNDED')))
      SELECT phone, count(*)::int AS total, (count(*) FILTER (WHERE ok))::int AS ok, array_agg(ok ORDER BY rn) FILTER (WHERE rn <= 5) AS last FROM f GROUP BY phone`);
    return new Map(rows.map((r) => { const rate = Math.round((r.ok / r.total) * 100); const recent = Math.round((r.last.filter(Boolean).length / r.last.length) * 100); return [r.phone, { total: r.total, delivered: r.ok, rate, last: r.last, trend: r.total <= 5 || recent === rate ? 'same' : recent > rate ? 'up' : 'down' }]; }));
  }
  @RequirePermission(P.ORDER_READ) @Get('orders') async list(@ZQuery(orderQuery) q: OrderQuery) {
    const where = this.where(q);
    const [total, items, by] = await Promise.all([
      this.db.order.count({ where }),
      this.db.order.findMany({ where, orderBy: [{ placedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.perPage, take: q.perPage, omit: { accessTokenHash: true, ip: true, userAgent: true }, include: { _count: { select: { items: true } }, addresses: { where: { type: 'SHIPPING' }, select: { fullName: true } }, shipments: { orderBy: { createdAt: 'desc' }, take: 1, select: { carrier: true, trackingNumber: true } } } }),
      this.db.order.groupBy({ by: ['status'], _count: true }),
    ]);
    const rates = await this.success(items.map((o) => o.phone)); const n = (s: readonly string[]) => by.filter((b) => s.includes(b.status)).reduce((x, b) => x + b._count, 0);
    return { items: items.map(({ addresses, shipments, ...o }) => ({ ...o, orderNumber: orderNumber(o.number), customerName: addresses[0]?.fullName ?? '', courier: shipments[0]?.carrier ?? null, trackingNumber: shipments[0]?.trackingNumber ?? null, success: rates.get(o.phone) ?? null })), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage), counts: { all: by.reduce((x, b) => x + b._count, 0), ...Object.fromEntries(Object.entries(ORDER_GROUPS).map(([k, s]) => [k, n(s)])) } };
  }
  @RequirePermission(P.ORDER_READ) @Get('orders/couriers') async couriers() {
    const used = await this.db.shipment.findMany({ distinct: ['carrier'], select: { carrier: true }, take: 50 }); const known = ['Pathao', 'Steadfast', 'RedX', 'Paperfly', 'Sundarban'];
    return [...known, ...used.map((u) => u.carrier).filter((c) => !known.some((k) => k.toLowerCase() === c.toLowerCase()))];
  }
  @RequirePermission(P.ORDER_WRITE) @Get('orders/export.csv') async export(@ZQuery(orderQuery) q: OrderQuery, @Req() req: AppRequest, @Res() res: Response) {
    const where = this.where(q);
    if ((await this.db.order.count({ where })) > 10_000) throw new BadRequestException('More than 10,000 orders match. Narrow the dates and export in parts.');
    const rows = await this.db.order.findMany({ where, orderBy: { placedAt: 'desc' }, include: { addresses: { where: { type: 'SHIPPING' } }, shipments: { orderBy: { createdAt: 'desc' }, take: 1 }, items: { select: { quantity: true } } } });
    await this.audit.log(req.user!.id, 'order.export', 'Order', null, undefined, { rows: rows.length }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="orders.csv"', 'Cache-Control': 'no-store' }).send(csv(['Order', 'Placed (Dhaka)', 'Customer', 'Phone', 'Email', 'Address', 'Area', 'District', 'Items', 'Status', 'Payment', 'Payment status', 'Courier', 'Tracking', 'Subtotal', 'Discount', 'Delivery', 'Packaging', 'Total', 'Note'], rows.map((o) => { const a = o.addresses[0]; return [orderNumber(o.number), o.placedAt.toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }), a?.fullName, `+88${o.phone}`, o.email, a?.line1, a?.area, a?.district, o.items.reduce((n, i) => n + i.quantity, 0), o.status, o.paymentMethod, o.paymentStatus, o.shipments[0]?.carrier, o.shipments[0]?.trackingNumber, o.subtotal, o.discountTotal, o.shippingTotal, o.packagingTotal, o.grandTotal, o.customerNote]; })));
  }
  @RequirePermission(P.ORDER_READ) @Get('orders/:id/customer') async customer(@Param('id') id: string) {
    const o = await this.db.order.findUnique({ where: { id }, select: { phone: true, addresses: { where: { type: 'SHIPPING' }, select: { fullName: true } } } });
    if (!o) throw new NotFoundException();
    const [all, rate] = await Promise.all([this.db.order.findMany({ where: { phone: o.phone }, orderBy: { placedAt: 'desc' }, take: 500, select: { id: true, number: true, status: true, grandTotal: true, placedAt: true, items: { select: { productName: true, quantity: true, imageUrl: true } }, shipments: { orderBy: { createdAt: 'desc' }, take: 1, select: { carrier: true } } } }), this.success([o.phone])]);
    const by = new Map<string, { courier: string; total: number; delivered: number; cancelled: number }>();
    for (const x of all) { const c = x.shipments[0]?.carrier; if (!c) continue; const r = by.get(c) ?? { courier: c, total: 0, delivered: 0, cancelled: 0 }; r.total++; if (x.status === 'DELIVERED') r.delivered++; if (['CANCELLED', 'REFUNDED'].includes(x.status)) r.cancelled++; by.set(c, r); }
    const count = (...s: string[]) => all.filter((x) => s.includes(x.status)).length;
    return { name: o.addresses[0]?.fullName ?? '', phone: o.phone, total: all.length, delivered: count('DELIVERED'), cancelled: count('CANCELLED', 'REFUNDED'), success: rate.get(o.phone) ?? null, couriers: [...by.values()].sort((a, b) => b.total - a.total), recent: all.slice(0, 10).map((x) => ({ id: x.id, orderNumber: orderNumber(x.number), status: x.status, total: x.grandTotal, placedAt: x.placedAt, first: x.items[0] ? `${x.items[0].productName} × ${x.items[0].quantity}` : '', more: Math.max(0, x.items.length - 1), image: x.items[0]?.imageUrl ?? null })) };
  }
  /** One current courier per order. Assigning is not shipping: the order status changes separately. */
  private async setCourier(id: string, b: z.infer<typeof courierInputSchema>, req: AppRequest) {
    const o = await this.db.order.findUnique({ where: { id }, select: { status: true, shipments: { orderBy: { createdAt: 'desc' }, take: 1 } } });
    if (!o) throw new NotFoundException();
    if (CLOSED.includes(o.status)) throw new BadRequestException('This order is closed, so its courier cannot be changed');
    const old = o.shipments[0]; const moved = !!old && old.carrier.toLowerCase() !== b.carrier.toLowerCase();
    // Another courier never inherits the previous courier's tracking.
    const data = { carrier: b.carrier, ...(b.trackingNumber !== undefined ? { trackingNumber: b.trackingNumber || null } : moved ? { trackingNumber: null } : {}), ...(b.trackingUrl !== undefined ? { trackingUrl: b.trackingUrl || null } : moved ? { trackingUrl: null } : {}) };
    let s = null;
    if (!b.carrier) { if (old) { if (old.status !== 'PENDING' || o.status === 'SHIPPED') throw new BadRequestException('This order was already handed to a courier'); await this.db.shipment.delete({ where: { id: old.id } }); } }
    else s = old ? await this.db.shipment.update({ where: { id: old.id }, data }) : await this.db.shipment.create({ data: { orderId: id, ...data, status: 'PENDING' } });
    await this.audit.log(req.user!.id, 'order.courier', 'Order', id, old ?? undefined, s ?? { carrier: null }, req.ip);
    if (s && b.notifyCustomer) await this.orders.sendShipmentEmail(s);
    return s;
  }
  @RequirePermission(P.ORDER_WRITE) @Put('orders/:id/courier') async courier(@Param('id') id: string, @ZBody(courierInputSchema) b: z.infer<typeof courierInputSchema>, @Req() req: AppRequest) { return { shipment: await this.setCourier(id, b, req) }; }
  /** Each order stands alone: one that cannot change is reported and the rest continue. */
  @RequirePermission(P.ORDER_WRITE) @HttpCode(200) @Post('orders/bulk') async bulk(@ZBody(bulkSchema) b: z.infer<typeof bulkSchema>, @Req() req: AppRequest) {
    if (b.status === 'REFUNDED') throw new BadRequestException('Refunds are recorded one order at a time');
    let updated = 0; const failed: { order: string; message: string }[] = [];
    for (const id of new Set(b.ids)) {
      try {
        if (b.status) { const before = await this.db.order.findUnique({ where: { id }, select: { status: true } }); const o = await this.orders.transition(id, b.status, req.user!.id, 'Bulk change', b.notifyCustomer); await this.audit.log(req.user!.id, 'order.status', 'Order', id, before, { status: o.status }, req.ip); }
        else await this.setCourier(id, { carrier: b.carrier!, notifyCustomer: false }, req);
        updated++;
      } catch (e) { const o = await this.db.order.findUnique({ where: { id }, select: { number: true } }); failed.push({ order: o ? orderNumber(o.number) : id, message: e instanceof HttpException ? e.message : 'Something went wrong. Please try again.' }); }
    }
    return { updated, failed };
  }
}
