import { Injectable } from '@nestjs/common';
import { fromMinor, toMinor, type ProfitExtrasDTO, type ProfitFiguresDTO, type ProfitTrendDTO } from '@roopelle/shared';
import { marginOf } from '../accounts/post.js';
import { dhakaDay } from '../purchases/purchases.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { orderNumber } from '../orders/orders.service.js';
import { AdjustmentsService } from '../stock/adjustments.service.js';
import { ExpensesService } from './expenses.service.js';
import { SOLD_ORDERS } from '../reports/sold.js';

type Delivered = { id: string; number: number; status: string; deliveredAt: Date; sales: string; returned: string; refunded: string; cost: string };

/**
 * Net profit for a range of Bangladesh days (inclusive) = net sale - cost of goods - courier, gateway and transfer fees - Expenses - Adjustment loss, where net sale = delivered sales - returns -
 * refunds beyond returned goods. Every figure is a sum of the rows listed under it, and each uses one date in Bangladesh time:
 * - sales, returns, refunds and cost of goods: the delivery day of an order that is Delivered or Partial delivery now, `outcomeAt` (the delivery outcome), else
 *   the last time it moved to one of those statuses, else the day it was placed. A Returned order sells nothing and costs nothing: its goods came back.
 * - courier fees: what Pathao took for an order (its posted payout, else the fee it reported), on the day of the order's outcome. A Returned order costs its fee too.
 * - gateway fees: what the payment gateway kept of an online payment, on the day it was paid. Transfer fees: the wallet rows, on their day.
 * - Expenses: approved ones, on the Expense date. Courier fees are not entered as Expenses (`expense.courierCategories`), so nothing is counted twice. Adjustment loss: `decidedAt`, the one definition in AdjustmentsService.loss.
 */
@Injectable()
export class NetProfitService {
  constructor(private readonly db: PrismaService, private readonly expenses: ExpensesService, private readonly adjustments: AdjustmentsService) {}

  /**
   * One row per delivered order, on the shared Sold rows (reports/sold.ts: the delivery day, what the Customer is charged, what late Returns took back).
   * - sales / returned: `charged` and `late` of that definition, in 2-place strings.
   * - refunded: the order's paid Refund records (ticket 24), whenever they were recorded.
   * - cost: `unitCost` (the Batch cost at Confirm) x units still kept, so fit returned units cost nothing; Unfit ones count as Adjustment loss once written off.
   */
  private delivered(from: string, to: string) {
    return this.db.$queryRaw<Delivered[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS})
      SELECT o.id, o.number, x.status, x.at AS "deliveredAt", (x.charged / 100.0)::numeric(14,2)::text AS sales, (x.late / 100.0)::numeric(14,2)::text AS returned,
        COALESCE((SELECT sum(f.amount) FROM "Refund" f WHERE f."orderId" = o.id AND f.status = 'PAID'), 0)::text AS refunded,
        COALESCE((SELECT sum(i."unitCost" * COALESCE(i."keptQuantity", i.quantity)) FROM "OrderItem" i
          WHERE i."orderId" = o.id AND (x.status = 'DELIVERED' OR i."keptQuantity" IS NOT NULL)), 0)::text AS cost
      FROM x JOIN "Order" o ON o.id = x.id
      WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY') AND x.day BETWEEN ${from}::date AND ${to}::date
      ORDER BY x.at DESC, o.number DESC`);
  }

  /** Pathao's fees by outcome day, and the delivery charge the Customers of those orders paid (a Returned order pays none). Unknown-fee orders are excluded from both cost and delivery comparison. */
  private async courier(from: string, to: string) {
    const [r] = await this.db.$queryRaw<{ orders: number; delivery: string; cod: string; charged: string; unknown: number }[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS})
      SELECT (count(*) FILTER (WHERE l.fee IS NOT NULL OR c."totalFee" IS NOT NULL))::int AS orders,
        (count(*) FILTER (WHERE l.fee IS NULL AND c."totalFee" IS NULL))::int AS unknown,
        COALESCE(sum(CASE WHEN l.fee IS NOT NULL THEN l.delivery WHEN c."totalFee" IS NOT NULL THEN LEAST(COALESCE(c."deliveryFee", c."totalFee"), c."totalFee") ELSE 0 END), 0)::text AS delivery,
        COALESCE(sum(CASE WHEN l.fee IS NOT NULL THEN l.cod WHEN c."totalFee" IS NOT NULL THEN c."totalFee" - LEAST(COALESCE(c."deliveryFee", c."totalFee"), c."totalFee") ELSE 0 END), 0)::text AS cod,
        COALESCE(sum(o."shippingTotal") FILTER (WHERE x.status <> 'RETURNED' AND (l.fee IS NOT NULL OR c."totalFee" IS NOT NULL)), 0)::text AS charged
      FROM x JOIN "Order" o ON o.id = x.id JOIN "Consignment" c ON c."orderId" = x.id AND c."consignmentId" IS NOT NULL
      LEFT JOIN LATERAL (SELECT sum(p."deliveryCharge" + p."codFee") AS fee, sum(p."deliveryCharge") AS delivery, sum(p."codFee") AS cod FROM "PathaoPayoutLine" p WHERE p."consignmentId" = c."consignmentId") l ON true
      WHERE x.day BETWEEN ${from}::date AND ${to}::date`);
    return { orders: r!.orders, unknown: r!.unknown, delivery: toMinor(r!.delivery), cod: toMinor(r!.cod), charged: toMinor(r!.charged) };
  }

  /** What the gateway kept of each confirmed online payment: the amount less the `store_amount` it reported. */
  private async gateway(from: string, to: string) {
    const [r] = await this.db.$queryRaw<{ fees: string; unknown: number }[]>(Prisma.sql`
      SELECT COALESCE(sum(p.amount - p.store), 0)::text AS fees, (count(*) FILTER (WHERE p.store IS NULL))::int AS unknown FROM (
        SELECT DISTINCT ON (t."paymentId") t."createdAt" AS at, t.amount, CASE WHEN t.payload->>'store_amount' ~ '^[0-9]{1,10}([.][0-9]{1,2})?$' AND (t.payload->>'store_amount')::numeric <= t.amount THEN (t.payload->>'store_amount')::numeric END AS store
        FROM "PaymentTransaction" t JOIN "Payment" m ON m.id = t."paymentId" AND m.status = 'PAID' WHERE t.type = 'VALIDATE' AND t.status = 'VALID' ORDER BY t."paymentId", t."createdAt") p
      WHERE (p.at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN ${from}::date AND ${to}::date`);
    return { fees: toMinor(r!.fees), unknown: r!.unknown };
  }

  private async transferFees(from: string, to: string) {
    const [r] = await this.db.$queryRaw<{ fees: string }[]>(Prisma.sql`
      SELECT COALESCE(sum(CASE WHEN direction = 'OUT' THEN amount ELSE -amount END), 0)::text AS fees FROM "AccountTransaction"
      WHERE category = 'TRANSFER_FEE' AND ("occurredAt" AT TIME ZONE 'Asia/Dhaka')::date BETWEEN ${from}::date AND ${to}::date`);
    return toMinor(r!.fees);
  }

  /** The statement of some days with everything it was added up from. */
  private async statement(from: string, to: string) {
    const [rows, expenses, loss, courier, gateway, transfer] = await Promise.all([this.delivered(from, to), this.expenses.report(from, to), this.adjustments.loss(from, to), this.courier(from, to), this.gateway(from, to), this.transferFees(from, to)]);
    const sum = (pick: (r: Delivered) => string) => rows.reduce((n, r) => n + toMinor(pick(r)), 0);
    const sales = sum((r) => r.sales);
    const returns = sum((r) => r.returned);
    // Money given back for a late Return is itself a Refund record (ADR 0005), so an order loses the larger of the two, never both.
    const refunds = rows.reduce((n, r) => n + Math.max(0, toMinor(r.refunded) - toMinor(r.returned)), 0);
    const netSale = sales - returns - refunds;
    const cogs = sum((r) => r.cost);
    const gross = netSale - cogs;
    const net = gross - courier.delivery - courier.cod - gateway.fees - transfer - toMinor(expenses.totals.total) - toMinor(loss.totalValue);
    const figures: ProfitFiguresDTO = {
      from, to, sales: fromMinor(sales), returns: fromMinor(returns), refunds: fromMinor(refunds), netSale: fromMinor(netSale), cogs: fromMinor(cogs), grossProfit: fromMinor(gross), grossMargin: marginOf(gross, netSale),
      courierDelivery: fromMinor(courier.delivery), courierCod: fromMinor(courier.cod), gatewayFees: fromMinor(gateway.fees), transferFees: fromMinor(transfer), expenses: expenses.totals.total, adjustmentLoss: fromMinor(toMinor(loss.totalValue)),
      netProfit: fromMinor(net), netMargin: marginOf(net, netSale),
    };
    return { figures, rows, expenses, loss, courier, gateway };
  }

  /** Only the figures, for the Accounts overview. */
  async figures(from: string, to: string) { return (await this.statement(from, to)).figures; }

  /** The statement, the orders and other rows under it, and the same number of days right before for comparison. */
  async report(from: string, to: string, page: number, perPage: number) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1; const back = (day: string, n: number) => new Date(Date.parse(day) - n * 86_400_000).toISOString().slice(0, 10);
    const [now, before, policy] = await Promise.all([this.statement(from, to), this.statement(back(from, days), back(from, 1)), this.expenses.policy()]);
    const { figures, rows, courier } = now; const previous = before.figures;
    const change = (k: keyof ProfitExtrasDTO['change']) => { const [a, b] = [toMinor(figures[k]), toMinor(previous[k])]; return b === 0 ? null : (Math.round(((a - b) * 1000) / Math.abs(b)) / 10).toFixed(1); };
    const couriers = new Set(policy.courierCategories.map((c) => c.toLowerCase()));
    const extras: ProfitExtrasDTO = {
      unknown: { courier: courier.unknown, gateway: now.gateway.unknown },
      delivery: { orders: courier.orders, charged: fromMinor(courier.charged), cost: fromMinor(courier.delivery + courier.cod), result: fromMinor(courier.charged - courier.delivery - courier.cod) },
      courierExpenses: fromMinor(now.expenses.rows.filter((r) => couriers.has(r.category.toLowerCase())).reduce((n, r) => n + toMinor(r.total), 0)),
      previous, change: { netSale: change('netSale'), grossProfit: change('grossProfit'), expenses: change('expenses'), netProfit: change('netProfit') },
    };
    const items = rows.slice((page - 1) * perPage, page * perPage).map((r) => ({ id: r.id, number: orderNumber(r.number), status: r.status, deliveredAt: r.deliveredAt.toISOString(), sales: r.sales, returned: r.returned, refunded: fromMinor(toMinor(r.refunded)), cost: r.cost }));
    return { ...figures, ...extras, orders: { items, total: rows.length, page, perPage, totalPages: Math.ceil(rows.length / perPage) }, expenseRows: now.expenses.rows, lossRows: now.loss.rows };
  }

  async trend(months: number): Promise<ProfitTrendDTO[]> {
    const today = dhakaDay(new Date()); const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))]; const out: ProfitTrendDTO[] = [];
    for (let i = months - 1; i >= 0; i--) {
      const from = new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 10); const to = new Date(Date.UTC(y, m - i, 0)).toISOString().slice(0, 10);
      const f = await this.figures(from, to); out.push({ month: from.slice(0, 7), netSale: f.netSale, grossProfit: f.grossProfit, netProfit: f.netProfit });
    }
    return out;
  }
}
