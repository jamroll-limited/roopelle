import { BadRequestException, Injectable } from '@nestjs/common';
import { DASHBOARD_ALERT_DEFAULTS, DASHBOARD_ALERTS, fromMinor, ORDER_STATUSES, PERMISSIONS as P, type BelowCostAlertDTO, type DashboardAlertName, type DashboardDayDTO, type DashboardFiguresDTO, type DashboardMonthDTO, type ExpiryAlertDTO, type PendingAlertDTO } from '@roopelle/shared';
import { Prisma, type OrderStatus } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { RedisService } from '../../infra/redis.service.js';
import { PartnerLedgerService } from '../delivery/partner-ledger.service.js';
import { HandoversService } from '../delivery/handovers.service.js';
import { orderNumber } from '../orders/orders.service.js';
import { PathaoPayoutService } from '../pathao/pathao-payout.service.js';
import { dhakaDay, PurchasesService } from '../purchases/purchases.service.js';
import { SOLD_ORDERS, soldBetween } from '../reports/sold.js';
import { StockService } from '../stock/stock.service.js';
import { dhakaStart, enteredWhere, UNPAID_ONLINE } from './order-filters.js';

type Thresholds = typeof DASHBOARD_ALERT_DEFAULTS;
/** How long the figures are kept; saving a `dashboard.*` setting drops them at once. */
export const FIGURES_CACHE_SECONDS = 300;
/** The Permission that opens each alert's list and puts its count on the figures. Product cost because the below-cost list shows the Batch cost. */
export const ALERT_PERMISSION = { pending: P.ORDER_VIEW, handovers: P.HANDOVER_MANAGE, cash: P.LEDGER_VIEW, pathao: P.LEDGER_VIEW, lowStock: P.PRODUCT_VIEW, expiry: P.PRODUCT_VIEW, belowCost: P.PRODUCT_COST } as const satisfies Record<DashboardAlertName, string>;
/** The setting each alert's list depends on; Handovers and Low stock have none (the Inventory alert level is per variant). */
const THRESHOLD: Partial<Record<DashboardAlertName, keyof Thresholds>> = { pending: 'pendingHours', cash: 'cashDays', pathao: 'pathaoDays', expiry: 'expiryDays', belowCost: 'belowCostDays' };
/** Orders that are going out: Confirmed or later, so not Pending, Rejected or Cancelled. */
const GOING_OUT = Prisma.raw(ORDER_STATUSES.filter((s) => s !== 'PENDING' && s !== 'REJECTED' && s !== 'CANCELLED').map((s) => `'${s}'`).join(', '));
/** Distinct Customers of `Order o`: the order's user, else its phone, never a staff account (the Reports' rule). `s` is the user, `u.units` the order's ordered units. */
const CUSTOMERS = Prisma.sql`count(DISTINCT COALESCE(o."userId", 'phone:' || o.phone)) FILTER (WHERE s.id IS NULL OR s."isStaff" = false)::int`;
const ORDER_JOINS = Prisma.sql`LEFT JOIN "User" s ON s.id = o."userId" LEFT JOIN LATERAL (SELECT sum(i.quantity) AS units FROM "OrderItem" i WHERE i."orderId" = o.id) u ON true`;

/**
 * Dashboard figures and the seven alerts (ticket 25). Every alert count is the length of the list the alert opens, from the same function, so they cannot disagree.
 * Figures are cached; the lists are always live. Thresholds are the `dashboard.*` Settings, falling back to DASHBOARD_ALERT_DEFAULTS.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly db: PrismaService, private readonly redis: RedisService, private readonly stock: StockService, private readonly ledger: PartnerLedgerService,
    private readonly payouts: PathaoPayoutService, private readonly handovers: HandoversService, private readonly purchases: PurchasesService,
  ) {}

  async thresholds(): Promise<Thresholds> {
    const t = { ...DASHBOARD_ALERT_DEFAULTS };
    for (const r of await this.db.setting.findMany({ where: { key: { startsWith: 'dashboard.' } } })) {
      const k = r.key.slice('dashboard.'.length) as keyof Thresholds;
      if (k in t && typeof r.value === 'number' && Number.isInteger(r.value)) t[k] = r.value;
    }
    return t;
  }

  /** Throws 400 unless `key` is a dashboard.* threshold and `value` a whole number from 1 to 1000. */
  static checkThreshold(key: string, value: unknown) {
    if (!(key.slice('dashboard.'.length) in DASHBOARD_ALERT_DEFAULTS) || typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000) throw new BadRequestException(`${key} must be a whole number from 1 to 1000`);
  }

  /** Only the parts `perms` may see. Cached per set of parts and Bangladesh day, so a Role never gets another Role's figures. */
  figures(perms: readonly string[], refresh = false): Promise<DashboardFiguresDTO> {
    const has = (p: string) => perms.includes(p); const day = dhakaDay(new Date());
    const held = [P.ORDER_VIEW, P.REPORT_VIEW, P.PURCHASE_VIEW, ...new Set(Object.values(ALERT_PERMISSION))].filter(has);
    return this.redis.cached(['dashboard'], `dashboard:${day}:${held.join(',')}`, FIGURES_CACHE_SECONDS, async () => {
      const t = await this.thresholds(); const out: DashboardFiguresDTO = { day, updatedAt: new Date().toISOString(), cacheSeconds: FIGURES_CACHE_SECONDS, alerts: {}, thresholds: t };
      const tomorrow = dhakaDay(new Date(Date.now() + 86_400_000));
      if (has(P.ORDER_VIEW)) { out.orders = await this.orderFigures(day, tomorrow); out.days = await this.dayCards(day, tomorrow, has(P.REPORT_VIEW)); }
      if (has(P.REPORT_VIEW)) { const monthFrom = `${day.slice(0, 8)}01`; const [today, month] = await Promise.all([soldBetween(this.db, day, day), soldBetween(this.db, monthFrom, day)]); out.sold = { today, month, monthFrom }; }
      const month = await this.month(day, { orders: has(P.ORDER_VIEW), amount: out.sold?.month, purchases: has(P.PURCHASE_VIEW) });
      if (month) out.month = month;
      for (const name of DASHBOARD_ALERTS) if (has(ALERT_PERMISSION[name])) out.alerts[name] = (await this.items(name, t)).length;
      return out;
    }, refresh);
  }

  /** Orders that entered the status today (the Orders list's `entered` filter) and tomorrow's Delivery date by status (its status and delivery date filters). */
  private async orderFigures(day: string, tomorrow: string): Promise<NonNullable<DashboardFiguresDTO['orders']>> {
    const due: Prisma.OrderWhereInput = { deliveryDate: new Date(`${tomorrow}T00:00:00.000Z`) };
    const today = (s: OrderStatus[]) => this.db.order.count({ where: enteredWhere(s, day, day) });
    const [pending, confirmed, rejected, delivered, returned, by, awaiting] = await Promise.all([
      today(['PENDING']), today(['CONFIRMED']), today(['REJECTED']), today(['DELIVERED', 'PARTIAL_DELIVERY']), today(['RETURNED']),
      this.db.order.groupBy({ by: ['status'], where: { AND: [due, { NOT: UNPAID_ONLINE }] }, _count: true }), this.db.order.count({ where: { AND: [due, UNPAID_ONLINE] } }),
    ]);
    const rows = ORDER_STATUSES.filter((s) => s !== 'CANCELLED' && s !== 'REJECTED').map((status) => ({ status: status as string, count: by.find((b) => b.status === status)?._count ?? 0 }));
    return { today: { pending, confirmed, rejected, delivered, returned }, tomorrow: { day: tomorrow, rows: [...rows, { status: 'AWAITING_PAYMENT', count: awaiting }].filter((r) => r.count > 0) } };
  }

  /**
   * The day cards: today and tomorrow by Delivery date (the Orders list's deliveryFrom/deliveryTo) over orders that are going out. Invoices are the orders with an invoice number
   * (given at Confirm), units the ordered quantity, value the order totals (only with `money`, which is Report view).
   */
  private async dayCards(day: string, tomorrow: string, money: boolean): Promise<NonNullable<DashboardFiguresDTO['days']>> {
    const rows = await this.db.$queryRaw<{ day: string; customers: number; invoices: number; units: number; minor: string }[]>(Prisma.sql`
      SELECT o."deliveryDate"::text AS day, ${CUSTOMERS} AS customers, count(o."invoiceNumber")::int AS invoices,
        COALESCE(sum(u.units), 0)::int AS units, COALESCE(sum(round(o."grandTotal" * 100)), 0)::text AS minor
      FROM "Order" o ${ORDER_JOINS}
      WHERE o."deliveryDate" IN (${day}::date, ${tomorrow}::date) AND o.status::text IN (${GOING_OUT}) GROUP BY o."deliveryDate"`);
    const card = (d: string): DashboardDayDTO => {
      const r = rows.find((x) => x.day === d);
      return { day: d, customers: r?.customers ?? 0, invoices: r?.invoices ?? 0, units: r?.units ?? 0, ...(money ? { value: fromMinor(Number(r?.minor ?? 0)) } : {}) };
    };
    return { today: card(day), tomorrow: card(tomorrow) };
  }

  /** The Current month summary, from the 1st to `day` (Bangladesh days). Each part is read only when `may` allows it, and the whole block is left out when none is. */
  private async month(day: string, may: { orders: boolean; amount: string | undefined; purchases: boolean }): Promise<DashboardMonthDTO | undefined> {
    if (!may.orders && may.amount === undefined && !may.purchases) return undefined;
    const from = `${day.slice(0, 8)}01`;
    const [orders, bought] = await Promise.all([
      may.orders ? this.monthOrders(from, day) : undefined,
      may.purchases ? this.purchases.report({ by: 'supplier', from, to: day }) : undefined,
    ]);
    return { from, to: day, ...(orders ? { orders } : {}), ...(may.amount !== undefined ? { deliveredAmount: may.amount } : {}), ...(bought ? { purchases: { units: bought.totals.units, amount: bought.totals.total } } : {}) };
  }

  /**
   * Order figures of the month. Orders, Customers, units and the Rejected and Cancelled units are of the orders placed in the month (Rejected and Cancelled: those now in that status);
   * Delivered units are the kept quantity of orders delivered in the month (the Reports' delivery day); New Customers are Customers registered in the month.
   */
  private async monthOrders(from: string, to: string): Promise<NonNullable<DashboardMonthDTO['orders']>> {
    const [placed] = await this.db.$queryRaw<{ orders: number; customers: number; units: number; rejected: number; cancelled: number }[]>(Prisma.sql`
      SELECT count(*)::int AS orders, ${CUSTOMERS} AS customers, COALESCE(sum(u.units), 0)::int AS units,
        COALESCE(sum(u.units) FILTER (WHERE o.status = 'REJECTED'), 0)::int AS rejected, COALESCE(sum(u.units) FILTER (WHERE o.status = 'CANCELLED'), 0)::int AS cancelled
      FROM "Order" o ${ORDER_JOINS}
      WHERE o."placedAt" >= ((${from}::date)::timestamp AT TIME ZONE 'Asia/Dhaka') AND o."placedAt" < ((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Dhaka')`);
    const [kept] = await this.db.$queryRaw<{ units: number }[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS})
      SELECT COALESCE(sum(COALESCE(i."keptQuantity", i.quantity)), 0)::int AS units FROM x JOIN "OrderItem" i ON i."orderId" = x.id
      WHERE (x.status = 'DELIVERED' OR (x.status = 'PARTIAL_DELIVERY' AND i."keptQuantity" IS NOT NULL))
        AND x.day BETWEEN ${from}::date AND ${to}::date`);
    const newCustomers = await this.db.user.count({ where: { isStaff: false, createdAt: { gte: dhakaStart(from), lt: dhakaStart(to, 86_400_000) } } });
    return { orders: placed.orders, customers: placed.customers, units: placed.units, rejectedUnits: placed.rejected, cancelledUnits: placed.cancelled, deliveredUnits: kept.units, newCustomers };
  }

  /** One alert's live list and the threshold behind it (null where it has none). */
  async alert(name: DashboardAlertName) {
    const t = await this.thresholds(); const key = THRESHOLD[name];
    return { threshold: key ? t[key] : null, items: await this.items(name, t) };
  }

  private items(name: DashboardAlertName, t: Thresholds): Promise<unknown[]> {
    switch (name) {
      case 'pending': return this.pending(t.pendingHours);
      case 'handovers': return this.handovers.list({ status: 'OPEN', before: dhakaDay(new Date()), page: 1, perPage: 1000 }, false).then((r) => r.items);
      case 'cash': return this.ledger.receivable().then((r) => r.rows.filter((p) => p.oldestDays > t.cashDays));
      case 'pathao': return this.payouts.unpaid(t.pathaoDays);
      case 'lowStock': return this.stock.lowStock();
      case 'expiry': return this.expiry(t.expiryDays);
      case 'belowCost': return this.belowCost(t.belowCostDays);
    }
  }

  /** Pending orders waiting more than `hours` hours: the staff queue, so unpaid online orders (which have their own tab) are left out. */
  private async pending(hours: number): Promise<PendingAlertDTO[]> {
    const rows = await this.db.order.findMany({ where: { status: 'PENDING', NOT: UNPAID_ONLINE, placedAt: { lt: new Date(Date.now() - hours * 3_600_000) } }, orderBy: [{ placedAt: 'asc' }, { number: 'asc' }], select: { id: true, number: true, placedAt: true, phone: true, grandTotal: true, addresses: { where: { type: 'SHIPPING' }, select: { fullName: true } } } });
    return rows.map((o) => ({ orderId: o.id, orderNumber: orderNumber(o.number), placedAt: o.placedAt.toISOString(), ageMinutes: Math.floor((Date.now() - o.placedAt.getTime()) / 60_000), customerName: o.addresses[0]?.fullName ?? '', phone: o.phone, total: o.grandTotal.toFixed(2) }));
  }

  /** Batches with stock left whose expiry date is within `days` Bangladesh days from today, or already past: soonest first. Cost is not part of it. */
  private expiry(days: number) {
    return this.db.$queryRaw<ExpiryAlertDTO[]>(Prisma.sql`
      SELECT b.id AS "batchId", b.code, to_char(b."expiresAt", 'YYYY-MM-DD') AS "expiresAt", (b."expiresAt" - (now() AT TIME ZONE 'Asia/Dhaka')::date)::int AS "daysLeft", b.quantity, v.id AS "variantId", v.sku, p.id AS "productId", p.name
      FROM "StockBatch" b JOIN "ProductVariant" v ON v.id = b."variantId" JOIN "Product" p ON p.id = v."productId" AND p."deletedAt" IS NULL
      WHERE b.quantity > 0 AND b."expiresAt" IS NOT NULL AND b."expiresAt" <= (now() AT TIME ZONE 'Asia/Dhaka')::date + ${days}::int
      ORDER BY b."expiresAt", p.name, b.code, b.id`);
  }

  /** Lines of orders placed in the last `days` Bangladesh days (today included, not Cancelled, Rejected or Returned) whose unit price is under the Batch cost taken at Confirm. */
  private async belowCost(days: number): Promise<BelowCostAlertDTO[]> {
    const rows = await this.db.$queryRaw<{ orderId: string; number: number; placedAt: Date; itemId: string; name: string; sku: string | null; quantity: number; unitPrice: string; unitCost: string; lineTotal: string }[]>(Prisma.sql`
      SELECT o.id AS "orderId", o.number, o."placedAt", i.id AS "itemId", i."productName" AS name, i.sku, i.quantity, round(i."lineTotal" / i.quantity, 2)::text AS "unitPrice", i."unitCost"::text AS "unitCost", i."lineTotal"::text AS "lineTotal"
      FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
      WHERE i."unitCost" IS NOT NULL AND i.quantity > 0 AND i."lineTotal" < i."unitCost" * i.quantity AND o.status NOT IN ('CANCELLED', 'REJECTED', 'RETURNED')
        AND o."placedAt" >= ${dhakaStart(dhakaDay(new Date(Date.now() - (days - 1) * 86_400_000)))}
      ORDER BY o."placedAt" DESC, o.number DESC, i.id`);
    return rows.map(({ number, placedAt, ...r }) => ({ ...r, orderNumber: orderNumber(number), placedAt: placedAt.toISOString() }));
  }
}
