import { BadRequestException, Controller, ForbiddenException, HttpException, Get, HttpCode, NotFoundException, Param, Post, Put, Req, Res } from '@nestjs/common';
import { courierInputSchema, dayText as day, fromMinor, toMinor, needsConfirmPermission, ORDER_STATUSES, PAYMENT_STATUSES, PERMISSIONS as P } from '@roopelle/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { RequireAnyPermission, RequirePermission, type AppRequest } from '../../common/auth.js';
import { csv } from '../../common/csv.js';
import { ZBody, ZQuery } from '../../common/zod.js';
import { config } from '../../config.js';
import { Prisma, type OrderStatus } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { orderNumber, OrdersService } from '../orders/orders.service.js';
import { rates } from '../customers/customers.controller.js';
import { pageQuery } from './admin-catalog.controller.js';
import { enteredWhere, UNPAID_ONLINE } from '../dashboard/order-filters.js';
import { CutoffService } from '../cutoff/cutoff.service.js';
import { PathaoService } from '../pathao/pathao.service.js';
import { SOLD, SOLD_ORDERS } from '../reports/sold.js';
import { ReturnsService } from '../returns/returns.service.js';
import { StockService } from '../stock/stock.service.js';

const COUNTED = Prisma.sql`o.status NOT IN ('CANCELLED','REJECTED')`;
const money = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/);
/** Unknown filter values are ignored, so an old or edited link still opens. */
const orderQuery = pageQuery.extend({ status: z.enum(ORDER_STATUSES).optional().catch(undefined), entered: z.string().transform((v) => v.split(',').filter((s): s is OrderStatus => (ORDER_STATUSES as readonly string[]).includes(s))).optional().catch(undefined), enteredFrom: day.optional().catch(undefined), enteredTo: day.optional().catch(undefined), awaiting: z.stringbool().optional().catch(undefined), payment: z.enum(PAYMENT_STATUSES).optional().catch(undefined), method: z.enum(['cod', 'paystation', 'sslcommerz', 'stripe']).optional().catch(undefined), courier: z.string().trim().max(80).optional(), from: day.optional().catch(undefined), to: day.optional().catch(undefined), deliveryFrom: day.optional().catch(undefined), deliveryTo: day.optional().catch(undefined), division: z.string().trim().max(64).optional(), district: z.string().trim().max(64).optional(), customer: z.string().trim().max(64).optional(), station: z.string().trim().max(64).optional(), phone: z.string().trim().max(20).optional(), min: money.optional().catch(undefined), max: money.optional().catch(undefined), /** Placed before or after the cutoff of the current cycle; ignored while the daily cutoff is off. */ cycle: z.enum(['before', 'after']).optional().catch(undefined) });
type OrderQuery = z.infer<typeof orderQuery>;
const rangeQuery = z.object({ range: z.enum(['all', 'today', 'week', 'month']).default('all') });
const topQuery = rangeQuery.extend({ by: z.enum(['category', 'brand', 'product']) });
/** `placed`: orders by the day they were placed; `delivered`: Sold, by delivery day (reports/sold.ts). */
const salesQuery = z.object({ range: z.enum(['year', 'month']).default('year'), basis: z.enum(['placed', 'delivered']).default('placed') });
const bulkSchema = z.object({ ids: z.array(z.string().max(64)).min(1).max(100), status: z.enum(ORDER_STATUSES).optional(), reason: z.string().trim().min(1).max(120).optional(), note: z.string().trim().max(1000).optional(), carrier: z.string().trim().min(1).max(80).optional(), notifyCustomer: z.boolean().default(false) }).refine((b) => !!b.status !== !!b.carrier, 'Choose a status or a courier');
export interface Success { total: number; delivered: number; rate: number; last: boolean[]; trend: 'up' | 'down' | 'same' }
const CLOSED = ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED', 'CANCELLED', 'REJECTED'];

const outcomeSelect = {
  status: true, items: { select: { keptQuantity: true } }, returns: { where: { late: true }, select: { status: true } },
} satisfies Prisma.OrderSelect;
/** Intake reserves units; only a checked late return that leaves nothing kept reverses delivery. */
function outcome(o: Prisma.OrderGetPayload<{ select: typeof outcomeSelect }>) {
  if (o.status === 'RETURNED') return 'returned';
  if (o.status === 'PARTIAL_DELIVERY') return 'delivered';
  if (o.status !== 'DELIVERED') return null;
  return o.returns.length && o.returns.every((r) => r.status === 'CHECKED') && o.items.every((i) => i.keptQuantity === 0) ? 'returned' : 'delivered';
}

@Controller('admin')
export class AdminInsightsController {
  constructor(private readonly db: PrismaService, private readonly orders: OrdersService, private readonly audit: AuditService, private readonly stock: StockService, private readonly cutoff: CutoffService, private readonly pathao: PathaoService, private readonly returns: ReturnsService) {}

  /** Start of a period in Bangladesh time. */
  private since(range: 'all' | 'today' | 'week' | 'month') {
    return range === 'all' ? Prisma.sql`TRUE` : Prisma.sql`o."placedAt" >= (date_trunc('day', now() AT TIME ZONE 'Asia/Dhaka') - make_interval(days => ${{ today: 0, week: 6, month: 29 }[range]}::int)) AT TIME ZONE 'Asia/Dhaka'`;
  }

  /* ---------- dashboard ---------- */
  @RequirePermission(P.REPORT_VIEW) @Get('dashboard/sales') async sales(@ZQuery(salesQuery) { range, basis }: z.infer<typeof salesQuery>) {
    const unit = range === 'year' ? Prisma.sql`'month'` : Prisma.sql`'day'`; const now = Prisma.sql`(now() AT TIME ZONE 'Asia/Dhaka')`;
    const start = range === 'year' ? Prisma.sql`date_trunc('year', ${now})` : Prisma.sql`date_trunc('day', ${now}) - interval '29 days'`;
    const end = range === 'year' ? Prisma.sql`date_trunc('year', ${now}) + interval '11 months'` : Prisma.sql`date_trunc('day', ${now})`;
    const back = range === 'year' ? Prisma.sql`interval '1 year'` : Prisma.sql`interval '30 days'`; const step = range === 'year' ? Prisma.sql`interval '1 month'` : Prisma.sql`interval '1 day'`;
    // One row per order: `at` in Bangladesh time and what it counts for.
    const rows = basis === 'placed' ? Prisma.sql`SELECT o."placedAt" AT TIME ZONE 'Asia/Dhaka' AS at, o."grandTotal" AS value FROM "Order" o WHERE ${COUNTED}`
      : Prisma.sql`SELECT x.at AT TIME ZONE 'Asia/Dhaka' AS at, (${SOLD} / 100.0)::numeric(14,2) AS value FROM (${SOLD_ORDERS}) x WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY')`;
    const points = await this.db.$queryRaw<{ date: string; future: boolean; revenue: string; orders: number; previous: string }[]>(Prisma.sql`
      WITH v AS (${rows}), s AS (SELECT date_trunc(${unit}, v.at) AS d, sum(v.value) AS r, count(*)::int AS n FROM v GROUP BY 1)
      SELECT to_char(g, 'YYYY-MM-DD') AS date, g > ${now} AS future, coalesce(a.r, 0)::text AS revenue, coalesce(a.n, 0) AS orders, coalesce(b.r, 0)::text AS previous
      FROM generate_series(${start}, ${end}, ${step}) g LEFT JOIN s a ON a.d = g LEFT JOIN s b ON b.d = g - ${back} ORDER BY g`);
    // The earlier period is cut at the same moment, so a part of this year is never compared with all of last year.
    const year = Prisma.sql`interval '1 year'`;
    const [{ total: previousTotal, year: lastYearTotal }] = await this.db.$queryRaw<{ total: string; year: string }[]>(Prisma.sql`WITH v AS (${rows})
      SELECT coalesce(sum(v.value) FILTER (WHERE v.at >= ${start} - ${back} AND v.at <= ${now} - ${back}), 0)::text AS total, coalesce(sum(v.value) FILTER (WHERE v.at >= ${start} - ${year} AND v.at <= ${now} - ${year}), 0)::text AS year FROM v`);
    return { range, basis, orders: points.reduce((n, p) => n + p.orders, 0), lastYearTotal, total: points.reduce((n, p) => n.plus(p.revenue), new Prisma.Decimal(0)).toFixed(2), previousTotal, points };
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
    const [customers, newCustomers, topCustomers, products, drafts, categories, menu, brands, featured, pay, rating, low, contact, wanted, reviews] = await Promise.all([
      this.db.user.count({ where: { isStaff: false } }), this.db.user.count({ where: { isStaff: false, createdAt: { gte: month } } }),
      when(P.CUSTOMER_VIEW, () => this.db.$queryRaw<{ name: string; orders: number }[]>(Prisma.sql`SELECT max(a."fullName") AS name, count(*)::int AS orders FROM "Order" o JOIN "OrderAddress" a ON a."orderId" = o.id AND a.type = 'SHIPPING' WHERE ${COUNTED} GROUP BY o.phone ORDER BY sum(o."grandTotal") DESC LIMIT 5`)),
      this.db.product.count({ where: { deletedAt: null, status: 'ACTIVE' } }), this.db.product.count({ where: { deletedAt: null, status: 'DRAFT' } }),
      this.db.category.count(), this.db.category.count({ where: { showInMenu: true, isActive: true } }), this.db.brand.count(), this.db.brand.count({ where: { isFeatured: true } }),
      when(P.REPORT_VIEW, () => this.db.$queryRaw<{ method: string; revenue: string; orders: number }[]>(Prisma.sql`SELECT o."paymentMethod" AS method, sum(o."grandTotal")::text AS revenue, count(*)::int AS orders FROM "Order" o WHERE ${COUNTED} GROUP BY 1 ORDER BY sum(o."grandTotal") DESC`)),
      this.db.productReview.aggregate({ where: { status: 'APPROVED' }, _avg: { rating: true }, _count: true }),
      when(P.PRODUCT_VIEW, async () => (await this.stock.lowStock()).length),
      when(P.REQUEST_MANAGE, () => this.db.contactRequest.count({ where: { status: 'NEW' } })), when(P.REQUEST_MANAGE, () => this.db.productRequest.count({ where: { status: 'NEW' } })), when(P.REQUEST_MANAGE, () => this.db.productReview.count({ where: { status: 'PENDING' } })),
    ]);
    return { customers: { total: customers, recent: newCustomers, top: topCustomers }, products: { active: products, drafts }, categories: { total: categories, inMenu: menu }, brands: { total: brands, featured }, payments: pay, rating: { average: rating._avg.rating, count: rating._count }, todo: { lowStock: low, requests: contact === null ? null : contact + (wanted ?? 0), reviews }, emailReady: can(P.SETTINGS_EDIT) ? config.MAIL_DRIVER === 'smtp' : true };
  }

  /* ---------- orders ---------- */
  private async cycleAt(q: OrderQuery) { const at = q.cycle && (await this.cutoff.getStatus()).cycleCutoffIso; return at ? new Date(at) : undefined; }
  private where(q: OrderQuery, cycleAt?: Date): Prisma.OrderWhereInput {
    const n = q.q ? this.orders.parseNumber(q.q) : -1; const at = (d: string, end = false) => new Date(new Date(`${d}T00:00:00+06:00`).getTime() + (end ? 86_400_000 : 0)); const dayOnly = (d: string) => new Date(`${d}T00:00:00.000Z`);
    return { AND: [
      q.status ? { status: q.status } : {}, q.status === 'PENDING' ? { NOT: UNPAID_ONLINE } : {}, q.awaiting ? UNPAID_ONLINE : {}, q.payment ? { paymentStatus: q.payment } : {}, q.method ? { paymentMethod: q.method } : {},
      q.entered?.length ? enteredWhere(q.entered, q.enteredFrom, q.enteredTo) : {},
      q.courier === 'none' ? { shipments: { none: {} } } : q.courier ? { shipments: { some: { carrier: { equals: q.courier, mode: 'insensitive' } } } } : {},
      q.from ? { placedAt: { gte: at(q.from) } } : {}, q.to ? { placedAt: { lt: at(q.to, true) } } : {}, q.min ? { grandTotal: { gte: q.min } } : {}, q.max ? { grandTotal: { lte: q.max } } : {},
      q.deliveryFrom ? { deliveryDate: { gte: dayOnly(q.deliveryFrom) } } : {}, q.deliveryTo ? { deliveryDate: { lte: dayOnly(q.deliveryTo) } } : {},
      q.customer ? { userId: q.customer } : {},
      cycleAt ? { placedAt: q.cycle === 'before' ? { lt: cycleAt } : { gte: cycleAt } } : {},
      q.station || q.district || q.division ? { addresses: { some: { type: 'SHIPPING', policeStationId: q.station || undefined, policeStation: { districtId: q.district || undefined, district: { divisionId: q.division || undefined } } } } } : {},
      q.phone?.replace(/\D/g, '') ? { phone: { contains: q.phone.replace(/\D/g, '').replace(/^88(?=01)/, '') } } : {},
      q.q ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q.replace(/[\s-]/g, '').replace(/^\+?88(?=01)/, '') } }, { addresses: { some: { type: 'SHIPPING', fullName: { contains: q.q, mode: 'insensitive' } } } }, ...(n > 0 ? [{ number: n }] : [])] } : {},
    ] };
  }
  /** The same customer and counters as Customers and the order detail; phone numbers are not unique identities. */
  private async success(ids: (string | null)[]): Promise<Map<string, Success>> {
    const result = new Map<string, Success>();
    const customers = ids.filter((id): id is string => !!id);
    if (!customers.length) return result;
    const rows = await this.db.user.findMany({ where: { id: { in: [...new Set(customers)] } }, select: {
      id: true, ordersCount: true, deliveredCount: true, returnedCount: true,
      orders: { where: { status: { in: ['DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED'] } }, orderBy: [{ placedAt: 'desc' }, { id: 'desc' }], take: 5, select: outcomeSelect },
    } });
    for (const u of rows) {
      const rate = rates(u).successRate;
      if (rate === null) continue;
      const total = u.deliveredCount + u.returnedCount;
      const last = u.orders.map((o) => outcome(o) === 'delivered');
      const recent = last.length ? Math.round((last.filter(Boolean).length / last.length) * 100) : rate;
      result.set(u.id, { total, delivered: u.deliveredCount, rate, last, trend: total <= 5 || recent === rate ? 'same' : recent > rate ? 'up' : 'down' });
    }
    return result;
  }
  /** Tabs: one count per status for the same filters as the list, minus the status itself, so a tab's count is what that tab lists. Pending leaves out unpaid online orders, which have their own Awaiting payment tab. */
  @RequirePermission(P.ORDER_VIEW) @Get('orders') async list(@ZQuery(orderQuery) q: OrderQuery) {
    const cycleAt = await this.cycleAt(q); const where = this.where(q, cycleAt); const base = this.where({ ...q, status: undefined, awaiting: undefined }, cycleAt);
    const [total, items, by, awaiting] = await Promise.all([
      this.db.order.count({ where }),
      this.db.order.findMany({ where, orderBy: [{ placedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.perPage, take: q.perPage, omit: { accessTokenHash: true, ip: true, userAgent: true }, include: { _count: { select: { items: true } }, addresses: { where: { type: 'SHIPPING' }, select: { fullName: true } }, shipments: { orderBy: { createdAt: 'desc' }, take: 1, select: { carrier: true, trackingNumber: true } }, consignment: { select: { state: true, pathaoStatus: true, trackingUrl: true } } } }),
      this.db.order.groupBy({ by: ['status'], where: { AND: [base, { NOT: UNPAID_ONLINE }] }, _count: true }),
      this.db.order.count({ where: { AND: [base, UNPAID_ONLINE] } }),
    ]);
    const success = await this.success(items.map((o) => o.userId));
    const pageTotals = {
      grandTotal: fromMinor(items.reduce((sum, o) => sum + toMinor(o.grandTotal), 0)),
      shippingTotal: fromMinor(items.reduce((sum, o) => sum + toMinor(o.shippingTotal), 0)),
    };
    const counts = { all: by.reduce((x, b) => x + b._count, 0) + awaiting, awaiting, ...Object.fromEntries(ORDER_STATUSES.map((s) => [s, by.find((b) => b.status === s)?._count ?? 0])) };
    return { items: items.map(({ addresses, shipments, ...o }) => ({ ...o, orderNumber: orderNumber(o.number), customerName: addresses[0]?.fullName ?? '', courier: shipments[0]?.carrier ?? null, trackingNumber: shipments[0]?.trackingNumber ?? null, success: o.userId ? success.get(o.userId) ?? null : null })), total, page: q.page, perPage: q.perPage, totalPages: Math.ceil(total / q.perPage), counts, pageTotals };
  }
  /** Work waiting at each stage, for the menu: orders to confirm, to pack, Handovers not accepted yet, and Pathao. Null for a page the Employee cannot open. */
  @RequireAnyPermission(P.ORDER_VIEW, P.PACK_MANAGE, P.HANDOVER_MANAGE, P.RETURN_CHECK) @Get('orders/menu-counts') async menuCounts(@Req() req: AppRequest) {
    const may = (p: (typeof P)[keyof typeof P]) => req.user!.permissions.includes(p);
    const [orders, packing, handovers, pathao, returns] = await Promise.all([
      may(P.ORDER_VIEW) ? this.db.order.count({ where: { status: 'PENDING', NOT: UNPAID_ONLINE } }) : null,
      may(P.PACK_MANAGE) ? this.db.order.count({ where: { status: 'CONFIRMED' } }) : null,
      may(P.HANDOVER_MANAGE) ? this.db.handover.count({ where: { status: 'OPEN' } }) : null,
      may(P.HANDOVER_MANAGE) ? this.pathao.waitingCount() : null,
      may(P.RETURN_CHECK) ? this.returns.pendingCount() : null,
    ]);
    return { orders, packing, handovers, pathao, returns };
  }
  @RequirePermission(P.ORDER_VIEW) @Get('orders/couriers') async couriers() {
    const used = await this.db.shipment.findMany({ distinct: ['carrier'], select: { carrier: true }, take: 50 }); const known = ['Pathao', 'Steadfast', 'RedX', 'Paperfly', 'Sundarban'];
    return [...known, ...used.map((u) => u.carrier).filter((c) => !known.some((k) => k.toLowerCase() === c.toLowerCase()))];
  }
  @RequirePermission(P.ORDER_EDIT) @Get('orders/export.csv') async export(@ZQuery(orderQuery) q: OrderQuery, @Req() req: AppRequest, @Res() res: Response) {
    const where = this.where(q, await this.cycleAt(q));
    if ((await this.db.order.count({ where })) > 10_000) throw new BadRequestException('More than 10,000 orders match. Narrow the dates and export in parts.');
    const rows = await this.db.order.findMany({ where, orderBy: [{ placedAt: 'desc' }, { id: 'desc' }], include: { addresses: { where: { type: 'SHIPPING' } }, shipments: { orderBy: { createdAt: 'desc' }, take: 1 }, items: { select: { quantity: true } } } });
    await this.audit.log(req.user!.id, 'order.export', 'Order', null, undefined, { rows: rows.length }, req.ip);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="orders.csv"', 'Cache-Control': 'no-store' }).send(csv(['Order', 'Placed (Dhaka)', 'Customer', 'Phone', 'Email', 'Address', 'Area', 'District', 'Items', 'Status', 'Payment', 'Payment status', 'Courier', 'Tracking', 'Subtotal', 'Discount', 'Delivery date', 'Delivery', 'Packaging', 'Total', 'Note'], rows.map((o) => { const a = o.addresses[0]; return [orderNumber(o.number), o.placedAt.toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }), a?.fullName, `+88${o.phone}`, o.email, a?.line1, a?.area, a?.district, o.items.reduce((n, i) => n + i.quantity, 0), o.status, o.paymentMethod, o.paymentStatus, o.shipments[0]?.carrier, o.shipments[0]?.trackingNumber, o.subtotal, o.discountTotal, o.deliveryDate?.toISOString().slice(0, 10), o.shippingTotal, o.packagingTotal, o.grandTotal, o.customerNote]; })));
  }
  @RequirePermission(P.ORDER_VIEW) @Get('orders/:id/customer') async customer(@Param('id') id: string) {
    const o = await this.db.order.findUnique({ where: { id }, select: { userId: true, phone: true, addresses: { where: { type: 'SHIPPING' }, select: { fullName: true } } } });
    if (!o) throw new NotFoundException();
    const [all, rate] = await Promise.all([
      this.db.order.findMany({ where: o.userId ? { userId: o.userId } : { userId: null, phone: o.phone }, orderBy: [{ placedAt: 'desc' }, { id: 'desc' }], take: 500, select: {
        ...outcomeSelect, id: true, number: true, grandTotal: true, placedAt: true, items: { select: { productName: true, quantity: true, keptQuantity: true, imageUrl: true } }, shipments: { orderBy: { createdAt: 'desc' }, take: 1, select: { carrier: true } },
      } }), this.success([o.userId]),
    ]);
    const success = o.userId ? rate.get(o.userId) ?? null : null;
    const by = new Map<string, { courier: string; total: number; delivered: number; returned: number; cancelled: number }>();
    let cancelled = 0;
    for (const x of all) {
      const wasCancelled = x.status === 'CANCELLED';
      if (wasCancelled) cancelled++;
      const courier = x.shipments[0]?.carrier;
      if (!courier) continue;
      const row = by.get(courier) ?? { courier, total: 0, delivered: 0, returned: 0, cancelled: 0 };
      row.total++;
      const result = outcome(x);
      if (result) row[result]++;
      if (wasCancelled) row.cancelled++;
      by.set(courier, row);
    }
    return { name: o.addresses[0]?.fullName ?? '', phone: o.phone, total: all.length, delivered: success?.delivered ?? 0, returned: success ? success.total - success.delivered : 0, cancelled, success, couriers: [...by.values()].sort((a, b) => b.total - a.total), recent: all.slice(0, 10).map((x) => ({ id: x.id, orderNumber: orderNumber(x.number), status: x.status, total: x.grandTotal, placedAt: x.placedAt, first: x.items[0] ? `${x.items[0].productName} × ${x.items[0].quantity}` : '', more: Math.max(0, x.items.length - 1), image: x.items[0]?.imageUrl ?? null })) };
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
    if (!b.carrier) { if (old) { if (old.status !== 'PENDING' || o.status === 'HANDED_OVER') throw new BadRequestException('This order was already handed to a courier'); await this.db.shipment.delete({ where: { id: old.id } }); } }
    else s = old ? await this.db.shipment.update({ where: { id: old.id }, data }) : await this.db.shipment.create({ data: { orderId: id, ...data, status: 'PENDING' } });
    await this.audit.log(req.user!.id, 'order.courier', 'Order', id, old ?? undefined, s ?? { carrier: null }, req.ip);
    if (s && b.notifyCustomer) await this.orders.sendShipmentEmail(s);
    return s;
  }
  @RequirePermission(P.ORDER_EDIT) @Put('orders/:id/courier') async courier(@Param('id') id: string, @ZBody(courierInputSchema) b: z.infer<typeof courierInputSchema>, @Req() req: AppRequest) { return { shipment: await this.setCourier(id, b, req) }; }
  /** Each order goes through the same rules as a single change (OrdersService.transition / cancel / reject); one that cannot change is reported and the rest continue. */
  @RequirePermission(P.ORDER_EDIT) @HttpCode(200) @Post('orders/bulk') async bulk(@ZBody(bulkSchema) b: z.infer<typeof bulkSchema>, @Req() req: AppRequest) {
    const can = (p: string) => (req.user!.permissions as string[]).includes(p);
    if (b.status === 'CANCELLED') { if (!can(P.ORDER_CANCEL)) throw new ForbiddenException('You do not have permission to cancel orders'); if (!b.reason) throw new BadRequestException('Choose a reason for cancelling'); }
    // Locked by the daily cutoff: refuse the whole request rather than list the same reason for every order.
    if (b.status === 'PACKED') await this.cutoff.check('packing', req.user);
    if (b.status && needsConfirmPermission(b.status)) await this.cutoff.check('confirm', req.user);
    let updated = 0; const failed: { order: string; message: string }[] = [];
    for (const id of new Set(b.ids)) {
      try {
        if (b.status) {
          const before = await this.db.order.findUnique({ where: { id }, select: { status: true } });
          if (needsConfirmPermission(b.status) && !can(P.ORDER_CONFIRM)) throw new ForbiddenException('You do not have permission to confirm or reject orders');
          const o = b.status === 'CANCELLED' ? await this.orders.cancel(id, req.user!.id, { reason: b.reason!, note: b.note })
            : b.status === 'REJECTED' && b.reason ? await this.orders.reject(id, req.user!.id, { reason: b.reason, note: b.note }, req.user)
              : await this.orders.transition(id, b.status, req.user!.id, b.note ?? 'Bulk change', b.notifyCustomer, req.user);
          await this.audit.log(req.user!.id, 'order.status', 'Order', id, before, { status: o.status }, req.ip);
        }
        else await this.setCourier(id, { carrier: b.carrier!, notifyCustomer: false }, req);
        updated++;
      } catch (e) { const o = await this.db.order.findUnique({ where: { id }, select: { number: true } }); failed.push({ order: o ? orderNumber(o.number) : id, message: e instanceof HttpException ? e.message : 'Something went wrong. Please try again.' }); }
    }
    return { updated, failed };
  }
}
