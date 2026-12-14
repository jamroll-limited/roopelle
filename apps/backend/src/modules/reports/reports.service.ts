import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { fromMinor, type AreaLevel, type AreaReportDTO, type AreaRowDTO, type AreaTotalsDTO, type SummaryReportDTO, type SummaryRowDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { dhakaDay, PurchasesService } from '../purchases/purchases.service.js';
import { SOLD, SOLD_ORDERS } from './sold.js';

export interface RangeInput { from?: string; to?: string }
export interface AreaInput extends RangeInput { divisionId?: string; districtId?: string }

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const percent = (change: number, previous: number) => (previous === 0 ? null : (Math.round((change * 1000) / previous) / 10).toFixed(1));
const money = (minor: string | number) => fromMinor(Number(minor));
export const NO_STATION = 'No Police station';

const KIND_LABEL: Record<string, string> = { OPENING: 'Opening stock', PURCHASE: 'Purchases', SALE: 'Sales', CANCEL: 'Cancelled orders', RETURN: 'Customer returns', ADJUSTMENT: 'Adjustments', IMPORT: 'Imports' };

/** The cells of the Area-wise table, for the screen and the CSV alike. */
export function areaTable(r: AreaReportDTO) {
  const row = (name: string, x: AreaTotalsDTO) => [name, x.orders, x.sold, x.previousOrders, x.previousSold, x.change, x.changePercent ?? ''];
  return {
    head: ['Name', `Orders ${r.from} to ${r.to}`, `Sold ${r.from} to ${r.to}`, `Orders ${r.previousFrom} to ${r.previousTo}`, `Sold ${r.previousFrom} to ${r.previousTo}`, 'Change', 'Change %'],
    rows: [...r.rows.map((x) => row(x.name, x)), row('Total', r.totals)],
  };
}
export const summaryTable = (r: SummaryReportDTO) => ({ head: ['Section', 'Figure', 'Quantity', 'Value'], rows: r.rows.map((x) => [x.section, x.label, x.quantity, x.value]) });

@Injectable()
export class ReportsService {
  constructor(private readonly db: PrismaService, private readonly purchases: PurchasesService) {}

  /** The days asked for; this month so far when none are given. */
  private range(f: RangeInput) {
    const today = dhakaDay(new Date());
    const from = f.from ?? `${today.slice(0, 8)}01`;
    const to = f.to ?? today;
    if (from > to) throw new BadRequestException({ message: 'The first day cannot be after the last day', errors: [{ path: 'from', message: 'The first day cannot be after the last day' }] });
    return { from, to };
  }

  /**
   * Sold value and delivered orders by Division, or by the Districts of one Division, or by the Police stations of one District, beside the same number of
   * days right before. The day is the delivery day: when the Delivery man (or a Manager's correction) set the outcome, in Bangladesh time. Orders with no
   * Police station are one "No Police station" row at Division level, so a level's rows always add up to its total and to the row above.
   */
  async area(f: AreaInput): Promise<AreaReportDTO> {
    const { from, to } = this.range(f);
    const previousTo = addDays(from, -1);
    const previousFrom = addDays(from, -(Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1));
    let level: AreaLevel = 'DIVISION';
    let division: AreaReportDTO['division'] = null;
    let district: AreaReportDTO['district'] = null;
    if (f.districtId) {
      const d = await this.db.district.findUnique({ where: { id: f.districtId }, select: { id: true, name: true, division: { select: { id: true, name: true } } } });
      if (!d) throw new NotFoundException('District not found');
      level = 'STATION'; district = { id: d.id, name: d.name }; division = d.division;
    } else if (f.divisionId) {
      division = await this.db.division.findUnique({ where: { id: f.divisionId }, select: { id: true, name: true } });
      if (!division) throw new NotFoundException('Division not found');
      level = 'DISTRICT';
    }
    const by = level === 'DIVISION' ? { id: Prisma.sql`dv.id`, name: Prisma.sql`dv.name`, scope: Prisma.empty }
      : level === 'DISTRICT' ? { id: Prisma.sql`di.id`, name: Prisma.sql`di.name`, scope: Prisma.sql`AND dv.id = ${division!.id}` }
        : { id: Prisma.sql`ps.id`, name: Prisma.sql`ps.name`, scope: Prisma.sql`AND di.id = ${district!.id}` };
    const found = await this.db.$queryRaw<{ id: string | null; name: string | null; orders: number; sold: string; porders: number; psold: string }[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS})
      SELECT ${by.id} AS id, ${by.name} AS name,
        count(*) FILTER (WHERE x.day >= ${from}::date)::int AS orders,
        COALESCE(sum(${SOLD}) FILTER (WHERE x.day >= ${from}::date), 0)::text AS sold,
        count(*) FILTER (WHERE x.day < ${from}::date)::int AS porders,
        COALESCE(sum(${SOLD}) FILTER (WHERE x.day < ${from}::date), 0)::text AS psold
      FROM x
      LEFT JOIN "OrderAddress" a ON a."orderId" = x.id AND a.type = 'SHIPPING'
      LEFT JOIN "PoliceStation" ps ON ps.id = a."policeStationId"
      LEFT JOIN "District" di ON di.id = ps."districtId"
      LEFT JOIN "Division" dv ON dv.id = di."divisionId"
      WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY') AND x.day BETWEEN ${previousFrom}::date AND ${to}::date ${by.scope}
      GROUP BY 1, 2`);
    const rows = found
      .map((r) => ({ ...r, soldMinor: Number(r.sold), previousMinor: Number(r.psold) }))
      .sort((a, b) => Number(a.id === null) - Number(b.id === null) || b.soldMinor - a.soldMinor || (a.name ?? '').localeCompare(b.name ?? ''));
    const row = (x: { orders: number; soldMinor: number; porders: number; previousMinor: number }) => ({
      orders: x.orders, sold: fromMinor(x.soldMinor), previousOrders: x.porders, previousSold: fromMinor(x.previousMinor),
      change: fromMinor(x.soldMinor - x.previousMinor), changePercent: percent(x.soldMinor - x.previousMinor, x.previousMinor),
    });
    const total = rows.reduce((n, r) => ({ orders: n.orders + r.orders, soldMinor: n.soldMinor + r.soldMinor, porders: n.porders + r.porders, previousMinor: n.previousMinor + r.previousMinor }), { orders: 0, soldMinor: 0, porders: 0, previousMinor: 0 });
    return { level, from, to, previousFrom, previousTo, division, district, rows: rows.map((r): AreaRowDTO => ({ id: r.id, name: r.name ?? NO_STATION, ...row(r) })), totals: row(total) };
  }

  /**
   * The Monthly summary for any days: one list of figures in sections. Each figure comes from the same source as its own list: Sold value equals the Area-wise
   * total, Purchases are the Purchase report, loss is the Adjustment report's (applied minus Adjustments at Batch cost), returns are checked Returns.
   */
  async summary(f: RangeInput): Promise<SummaryReportDTO> {
    const { from, to } = this.range(f);
    const rows: SummaryRowDTO[] = [];
    const add = (section: string, label: string, quantity: number | null, value: string | null) => rows.push({ section, label, quantity, value });
    const dayIn = (col: Prisma.Sql) => Prisma.sql`(${col} AT TIME ZONE 'Asia/Dhaka')::date BETWEEN ${from}::date AND ${to}::date`;
    const start = Prisma.sql`((${from}::date)::timestamp AT TIME ZONE 'Asia/Dhaka')`;
    const end = Prisma.sql`((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Dhaka')`;

    // Sales
    const sales = await this.db.$queryRaw<{ status: string; n: number; ordered: string; charged: string; sold: string }[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS})
      SELECT x.status, count(*)::int AS n, COALESCE(sum(x.ordered), 0)::text AS ordered, COALESCE(sum(x.charged), 0)::text AS charged, COALESCE(sum(${SOLD}), 0)::text AS sold
      FROM x WHERE x.day BETWEEN ${from}::date AND ${to}::date GROUP BY x.status`);
    const of = (s: string) => sales.find((r) => r.status === s);
    const delivered = of('DELIVERED'); const partial = of('PARTIAL_DELIVERY'); const returned = of('RETURNED');
    const charged = Number(delivered?.charged ?? 0) + Number(partial?.charged ?? 0);
    const sold = Number(delivered?.sold ?? 0) + Number(partial?.sold ?? 0);
    add('Sales', 'Delivered orders', delivered?.n ?? 0, money(delivered?.charged ?? 0));
    add('Sales', 'Partial deliveries', partial?.n ?? 0, money(partial?.charged ?? 0));
    add('Sales', 'Late returns deducted', null, money(charged - sold));
    add('Sales', 'Sold value', (delivered?.n ?? 0) + (partial?.n ?? 0), fromMinor(sold));
    add('Sales', 'Returned orders', returned?.n ?? 0, money(returned?.ordered ?? 0));

    // Purchases
    const bought = await this.purchases.report({ by: 'supplier', from, to });
    add('Purchases', 'Purchases', bought.totals.purchases, bought.totals.total);
    add('Purchases', 'Units bought', bought.totals.units, null);

    // Stock
    const [onHand] = await this.db.$queryRaw<{ units: number; minor: string }[]>(Prisma.sql`
      SELECT COALESCE(sum(m.quantity), 0)::int AS units, COALESCE(sum(round(m.quantity * b."unitCost" * 100)), 0)::text AS minor
      FROM "StockMovement" m JOIN "StockBatch" b ON b.id = m."batchId" WHERE m."createdAt" < ${end}`);
    add('Stock', 'On hand at the end of the last day, at Batch cost', onHand.units, money(onHand.minor));
    const moved = await this.db.$queryRaw<{ kind: string; inq: number; inv: string; outq: number; outv: string }[]>(Prisma.sql`
      SELECT m.kind::text AS kind,
        COALESCE(sum(m.quantity) FILTER (WHERE m.quantity > 0), 0)::int AS inq, COALESCE(sum(round(m.quantity * b."unitCost" * 100)) FILTER (WHERE m.quantity > 0), 0)::text AS inv,
        COALESCE(-sum(m.quantity) FILTER (WHERE m.quantity < 0), 0)::int AS outq, COALESCE(-sum(round(m.quantity * b."unitCost" * 100)) FILTER (WHERE m.quantity < 0), 0)::text AS outv
      FROM "StockMovement" m JOIN "StockBatch" b ON b.id = m."batchId" WHERE m."createdAt" >= ${start} AND m."createdAt" < ${end} GROUP BY m.kind`);
    for (const kind of Object.keys(KIND_LABEL)) {
      const m = moved.find((r) => r.kind === kind);
      if (m?.inq) add('Stock', `In: ${KIND_LABEL[kind]}`, m.inq, money(m.inv));
      if (m?.outq) add('Stock', `Out: ${KIND_LABEL[kind]}`, m.outq, money(m.outv));
    }

    // Returns
    const [ret] = await this.db.$queryRaw<{ returns: number; fit: number; fitv: string; unfit: number; unfitv: string; missing: number; missingv: string }[]>(Prisma.sql`
      SELECT count(DISTINCT r.id)::int AS returns,
        COALESCE(sum(l."fitQuantity"), 0)::int AS fit, COALESCE(sum(round(l."fitQuantity" * COALESCE(i."unitCost", 0) * 100)), 0)::text AS fitv,
        COALESCE(sum(l."unfitQuantity"), 0)::int AS unfit, COALESCE(sum(round(l."unfitQuantity" * COALESCE(i."unitCost", 0) * 100)), 0)::text AS unfitv,
        COALESCE(sum(l."missingQuantity") FILTER (WHERE NOT r.late), 0)::int AS missing, COALESCE(sum(round(l."missingQuantity" * i."unitPrice" * 100)) FILTER (WHERE NOT r.late), 0)::text AS missingv
      FROM "Return" r JOIN "ReturnLine" l ON l."returnId" = r.id JOIN "OrderItem" i ON i.id = l."orderItemId"
      WHERE r.status = 'CHECKED' AND ${dayIn(Prisma.sql`r."checkedAt"`)}`);
    add('Returns', 'Returns checked', ret.returns, null);
    add('Returns', 'Fit units (back on hand), at Batch cost', ret.fit, money(ret.fitv));
    add('Returns', 'Unfit units, at Batch cost', ret.unfit, money(ret.unfitv));
    add('Returns', 'Missing units, at sale price', ret.missing, money(ret.missingv));
    const [back] = await this.db.$queryRaw<{ q: number; minor: string }[]>(Prisma.sql`SELECT COALESCE(sum(quantity), 0)::int AS q, COALESCE(sum(round(amount * 100)), 0)::text AS minor FROM "SupplierReturn" WHERE ${dayIn(Prisma.sql`"createdAt"`)}`);
    add('Returns', 'Sent back to Suppliers, at Batch cost', back.q, money(back.minor));

    // Adjustments (loss: applied minus Adjustments at Batch cost)
    const lost = await this.db.$queryRaw<{ reason: string; q: number; minor: string }[]>(Prisma.sql`
      SELECT a.reason, sum(-a.quantity)::int AS q, sum(round(-a.quantity * b."unitCost" * 100))::text AS minor
      FROM "Adjustment" a JOIN "StockBatch" b ON b.id = a."batchId"
      WHERE a.status = 'APPLIED' AND a.quantity < 0 AND ${dayIn(Prisma.sql`a."decidedAt"`)} GROUP BY a.reason ORDER BY a.reason`);
    for (const l of lost) add('Adjustments', `Loss: ${l.reason}`, l.q, money(l.minor));
    add('Adjustments', 'Total loss', lost.reduce((n, l) => n + l.q, 0), fromMinor(lost.reduce((n, l) => n + Number(l.minor), 0)));

    // Customers: a Customer is new when their first order of all time was placed in these days, returning when they ordered in these days and before them.
    const [who] = await this.db.$queryRaw<{ fresh: number; again: number }[]>(Prisma.sql`
      WITH o AS (
        SELECT COALESCE(o."userId", 'phone:' || o.phone) AS k, (o."placedAt" AT TIME ZONE 'Asia/Dhaka')::date AS day
        FROM "Order" o LEFT JOIN "User" u ON u.id = o."userId" WHERE u.id IS NULL OR u."isStaff" = false
      ), first AS (SELECT k, min(day) AS day FROM o GROUP BY k)
      SELECT count(*) FILTER (WHERE first.day >= ${from}::date)::int AS fresh, count(*) FILTER (WHERE first.day < ${from}::date)::int AS again
      FROM first WHERE EXISTS (SELECT 1 FROM o WHERE o.k = first.k AND o.day BETWEEN ${from}::date AND ${to}::date)`);
    add('Customers', 'New customers (first order in these days)', who.fresh, null);
    add('Customers', 'Returning customers (ordered in these days and before)', who.again, null);

    // Sales per Brand: the kept lines of orders delivered in these days (a line with no kept quantity yet counts in full)
    const brands = await this.db.$queryRaw<{ name: string; units: number; minor: string }[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS})
      SELECT COALESCE(br.name, 'No Brand') AS name, sum(COALESCE(i."keptQuantity", i.quantity))::int AS units,
        sum(round(i."lineTotal" * 100 * COALESCE(i."keptQuantity", i.quantity) / i.quantity))::text AS minor
      FROM x JOIN "OrderItem" i ON i."orderId" = x.id LEFT JOIN "Product" p ON p.id = i."productId" LEFT JOIN "Brand" br ON br.id = p."brandId"
      WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY') AND x.day BETWEEN ${from}::date AND ${to}::date
      GROUP BY br.id, br.name HAVING sum(COALESCE(i."keptQuantity", i.quantity)) > 0`);
    for (const b of brands.sort((a, c) => Number(c.minor) - Number(a.minor) || a.name.localeCompare(c.name))) add('Sales per Brand', b.name, b.units, money(b.minor));

    return { from, to, rows };
  }
}
