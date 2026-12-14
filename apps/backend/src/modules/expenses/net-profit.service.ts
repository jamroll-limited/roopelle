import { Injectable } from '@nestjs/common';
import { fromMinor, toMinor } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma.service.js';
import { orderNumber } from '../orders/orders.service.js';
import { AdjustmentsService } from '../stock/adjustments.service.js';
import { ExpensesService } from './expenses.service.js';
import { SOLD_ORDERS } from '../reports/sold.js';

type Delivered = { id: string; number: number; status: string; deliveredAt: Date; sales: string; returned: string; refunded: string; cost: string };

/**
 * Net profit for a range of Bangladesh days (inclusive) = net sale - cost of goods - Expenses - Adjustment loss, where net sale = delivered sales - returns -
 * refunds beyond returned goods. Every figure is a sum of the rows listed under it, and each uses one date in Bangladesh time:
 * - sales, returns, refunds and cost of goods: the delivery day of an order that is Delivered or Partial delivery now, `outcomeAt` (the delivery outcome), else
 *   the last time it moved to one of those statuses, else the day it was placed. A Returned order sells nothing and costs nothing: its goods came back.
 * - Expenses: the Expense date. Adjustment loss: `decidedAt`, the one definition in AdjustmentsService.loss.
 */
@Injectable()
export class NetProfitService {
  constructor(private readonly db: PrismaService, private readonly expenses: ExpensesService, private readonly adjustments: AdjustmentsService) {}

  /**
   * One row per delivered order, on the shared Sold rows (reports/sold.ts: the delivery day, what the Customer is charged, what late Returns took back).
   * - sales / returned: `charged` and `late` of that definition, in 2-place strings.
   * - refunded: the order's Refund records (ticket 24), whenever they were recorded.
   * - cost: `unitCost` (the Batch cost at Confirm) x units still kept, so fit returned units cost nothing; Unfit ones count as Adjustment loss once written off.
   */
  private delivered(from: string, to: string) {
    return this.db.$queryRaw<Delivered[]>(Prisma.sql`
      WITH x AS (${SOLD_ORDERS})
      SELECT o.id, o.number, x.status, x.at AS "deliveredAt", (x.charged / 100.0)::numeric(14,2)::text AS sales, (x.late / 100.0)::numeric(14,2)::text AS returned,
        COALESCE((SELECT sum(f.amount) FROM "Refund" f WHERE f."orderId" = o.id), 0)::text AS refunded,
        COALESCE((SELECT sum(i."unitCost" * COALESCE(i."keptQuantity", i.quantity)) FROM "OrderItem" i
          WHERE i."orderId" = o.id AND (x.status = 'DELIVERED' OR i."keptQuantity" IS NOT NULL)), 0)::text AS cost
      FROM x JOIN "Order" o ON o.id = x.id
      WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY') AND x.day BETWEEN ${from}::date AND ${to}::date
      ORDER BY x.at DESC, o.number DESC`);
  }

  async report(from: string, to: string, page: number, perPage: number) {
    const [rows, expenses, loss] = await Promise.all([this.delivered(from, to), this.expenses.report(from, to), this.adjustments.loss(from, to)]);
    const sum = (pick: (r: Delivered) => string) => rows.reduce((n, r) => n + toMinor(pick(r)), 0);
    const sales = sum((r) => r.sales);
    const returns = sum((r) => r.returned);
    // Money given back for a late Return is itself a Refund record (ADR 0005), so an order loses the larger of the two, never both.
    const refunds = rows.reduce((n, r) => n + Math.max(0, toMinor(r.refunded) - toMinor(r.returned)), 0);
    const netSale = sales - returns - refunds;
    const cogs = sum((r) => r.cost);
    const spent = toMinor(expenses.totals.total);
    const lost = toMinor(loss.totalValue);
    const items = rows.slice((page - 1) * perPage, page * perPage).map((r) => ({ id: r.id, number: orderNumber(r.number), status: r.status, deliveredAt: r.deliveredAt.toISOString(), sales: r.sales, returned: r.returned, refunded: fromMinor(toMinor(r.refunded)), cost: r.cost }));
    return {
      from, to,
      sales: fromMinor(sales), returns: fromMinor(returns), refunds: fromMinor(refunds), netSale: fromMinor(netSale), cogs: fromMinor(cogs), expenses: fromMinor(spent), adjustmentLoss: fromMinor(lost), netProfit: fromMinor(netSale - cogs - spent - lost),
      orders: { items, total: rows.length, page, perPage, totalPages: Math.ceil(rows.length / perPage) },
      expenseRows: expenses.rows,
      lossRows: loss.rows,
    };
  }
}
