import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { csv } from '../../common/csv.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { StockService } from '../stock/stock.service.js';
import { dhakaRange } from './range.js';

type Filter = Parameters<StockService['inventory']>[0];
type Cell = string | number | Date | null;
interface Sheet { name: string; columns: { header: string; width: number; numFmt?: string }[]; rows: Cell[][] }
interface Bought { variantId: string; customer: string; phone: string; orders: number; quantity: number; lastAt: Date }

const STATUS = { IN_STOCK: 'In stock', LOW_STOCK: 'Low stock', OUT_OF_STOCK: 'Out of stock', UNTRACKED: 'Untracked' };
const REQUEST = { NEW: 'New', IN_PROGRESS: 'In progress', RESOLVED: 'Resolved', CLOSED: 'Closed' };
const dhakaDay = (at: Date | string) => new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Dhaka' });
/** Money and percents become numbers, so the sheet can add and sort them. */
const num = (v: string | null) => (v === null ? null : Number(v));
const MONEY = '#,##0.00';

/**
 * The Inventory download: one row per variant, and in Excel also who ordered what and what Customers asked for.
 * With days given, the first sheet holds the variants whose stock came in on them (as on the page) and counts only that stock as purchased;
 * orders count by the day they were placed and requests by the day they were made. The average price is always over every Purchase.
 */
@Injectable()
export class InventoryExportService {
  constructor(private readonly db: PrismaService, private readonly stock: StockService) {}

  private async sheets(q: Filter, may: { cost: boolean; customers: boolean; requests: boolean }): Promise<Sheet[]> {
    const { items } = await this.stock.inventory(q, may.cost, false);
    // Orders and requests keep the product filters, but not the ones about stock: a product people wait for often got none in those days.
    const all = (await this.stock.inventory({ q: q.q, brandId: q.brandId, categoryId: q.categoryId, sort: q.sort, page: 1, perPage: 1 }, false, false)).items;
    const byId = new Map(all.map((v) => [v.variantId, v])); const ids = [...byId.keys()]; const at = dhakaRange(q.from, q.to);

    const bought = await this.db.$queryRaw<Bought[]>(Prisma.sql`
      SELECT i."variantId", max(coalesce(u.name, a."fullName", '')) AS customer, max(coalesce(u.phone, o.phone)) AS phone, count(DISTINCT o.id)::int AS orders, sum(i.quantity)::int AS quantity, max(o."placedAt") AS "lastAt"
      FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId" LEFT JOIN "User" u ON u.id = o."userId" LEFT JOIN "OrderAddress" a ON a."orderId" = o.id AND a.type = 'SHIPPING'
      WHERE i."variantId" = ANY(${ids}) AND o.status NOT IN ('CANCELLED', 'REJECTED')
        ${at?.gte ? Prisma.sql`AND o."placedAt" >= ${at.gte}` : Prisma.empty} ${at?.lt ? Prisma.sql`AND o."placedAt" < ${at.lt}` : Prisma.empty}
      GROUP BY i."variantId", coalesce(o."userId", o.phone) ORDER BY quantity DESC, customer, i."variantId"`);
    const requests = await this.db.priceRequest.findMany({ where: { createdAt: at, variantId: { in: ids } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { user: { select: { name: true, phone: true } } } });

    const ordered = new Map<string, number>(); for (const b of bought) ordered.set(b.variantId, (ordered.get(b.variantId) ?? 0) + b.quantity);
    const wanted = new Map<string, { people: number; units: number }>();
    for (const r of requests) if (r.status === 'NEW' || r.status === 'IN_PROGRESS') { const w = wanted.get(r.variantId) ?? { people: 0, units: 0 }; w.people++; w.units += r.quantity; wanted.set(r.variantId, w); }
    const inRange = (b: (typeof items)[number]['batches'][number]) => { const on = b.purchase?.purchasedAt ?? dhakaDay(b.receivedAt); return (!q.from || on >= q.from) && (!q.to || on <= q.to); };

    const sheets: Sheet[] = [{
      name: 'Inventory',
      columns: [
        { header: 'Unique ID', width: 28 }, { header: 'Brand', width: 20 }, { header: 'Product name', width: 44 }, { header: 'Variant', width: 18 }, { header: 'SKU', width: 18 }, { header: 'On hand', width: 10 }, { header: 'Status', width: 14 }, { header: 'Purchased qty', width: 14 },
        ...(may.cost ? [{ header: 'Average price', width: 14, numFmt: MONEY }] : []), { header: 'Selling price', width: 14, numFmt: MONEY }, ...(may.cost ? [{ header: 'Margin ratio %', width: 14, numFmt: '0.0' }] : []),
        { header: 'Ordered qty', width: 12 }, { header: 'Customers asking', width: 17 }, { header: 'Asked qty', width: 11 },
      ],
      rows: items.map((v) => [
        v.variantId, v.brand?.name ?? 'No brand', v.productName, v.variantName, v.sku, v.onHand, STATUS[v.stockState], v.batches.reduce((n, b) => n + (inRange(b) ? (b.purchasedQty ?? 0) : 0), 0),
        ...(may.cost ? [num(v.averagePrice)] : []), num(v.sellingPrice), ...(may.cost ? [num(v.marginRatio)] : []),
        ordered.get(v.variantId) ?? 0, wanted.get(v.variantId)?.people ?? 0, wanted.get(v.variantId)?.units ?? 0,
      ]),
    }];
    const product = (id: string): Cell[] => { const v = byId.get(id)!; return [v.brand?.name ?? 'No brand', v.productName, v.variantName, v.sku]; };
    const who = [{ header: 'Customer', width: 26 }, { header: 'Phone', width: 16 }, { header: 'Brand', width: 20 }, { header: 'Product name', width: 44 }, { header: 'Variant', width: 18 }, { header: 'SKU', width: 18 }];
    if (may.customers) sheets.push({
      name: 'Customer orders', columns: [...who, { header: 'Orders', width: 9 }, { header: 'Ordered qty', width: 12 }, { header: 'Last ordered', width: 14 }],
      rows: bought.map((b) => [b.customer, b.phone, ...product(b.variantId), b.orders, b.quantity, dhakaDay(b.lastAt)]),
    });
    if (may.requests) sheets.push({
      name: 'Customer demand', columns: [...who, { header: 'Wanted qty', width: 12 }, { header: 'Offered price', width: 14, numFmt: MONEY }, { header: 'Selling price', width: 14, numFmt: MONEY }, { header: 'Note', width: 40 }, { header: 'Status', width: 13 }, { header: 'Requested', width: 14 }],
      rows: requests.map((r) => [r.user.name, r.user.phone, ...product(r.variantId), r.quantity, Number(r.offeredPrice), num(byId.get(r.variantId)!.sellingPrice), r.note, REQUEST[r.status], dhakaDay(r.createdAt)]),
    });
    return sheets;
  }

  /** The first sheet only: a CSV holds one table. */
  async csv(q: Filter, cost: boolean) {
    const [s] = await this.sheets(q, { cost, customers: false, requests: false });
    return csv(s.columns.map((c) => c.header), s.rows);
  }

  async xlsx(q: Filter, may: { cost: boolean; customers: boolean; requests: boolean }): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    for (const s of await this.sheets(q, may)) {
      const ws = wb.addWorksheet(s.name, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = s.columns.map((c) => ({ header: c.header, width: c.width, ...(c.numFmt ? { style: { numFmt: c.numFmt } } : {}) }));
      ws.addRows(s.rows);
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
      ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBF1740' } }; });
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
