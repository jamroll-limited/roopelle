import { fromMinor } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../infra/prisma.service.js';

/**
 * The value, in minor units, that the late Returns of one order take off Sold (`late` below), as a scalar sub-select; `order` is the SQL alias of the order row.
 * `also` adds conditions on the Return (alias `rt`). ReturnsService.check lowers the Customer's Total spent by this value over the checked late Returns with the
 * one just checked, less without it: the report's figure for that Return, and over several Returns of one order the steps add up to the report's figure for the order.
 */
export const lateReturnMinor = (order: Prisma.Sql, also: Prisma.Sql = Prisma.empty) => Prisma.sql`(
  SELECT round(COALESCE(r.sub - ${order}."discountTotal" * r.sub / NULLIF(${order}.subtotal, 0), 0) * 100)::bigint
  FROM (
    SELECT sum(round(i."lineTotal" * u.units / i.quantity, 2)) AS sub
    FROM (SELECT rl."orderItemId" AS id, sum(rl.quantity - COALESCE(rl."missingQuantity", 0)) AS units FROM "ReturnLine" rl JOIN "Return" rt ON rt.id = rl."returnId" WHERE rt."orderId" = ${order}.id AND rt.late ${also} GROUP BY 1) u
    JOIN "OrderItem" i ON i.id = u.id) r)`;

/**
 * THE definition of "Sold", shared by the Area-wise and Monthly reports, Net profit and the Dashboard.
 * One row per order that carries a delivery outcome (Delivered, Partial delivery, Returned), money in minor units:
 * - `at` / `day`: when the outcome was set (`outcomeAt`; an order moved to its status by hand has none, so the last move to that status, and as a last resort when it
 *   was placed) and that moment's Bangladesh day.
 * - `charged`: what the Customer is charged for what they kept (`outcomeTotal`, else the order total). Refused units of a Partial delivery are already out of it.
 * - `late`: units a Late return took back from a Delivered order (received less short), at line total less their share of the order discount
 *   (the rule in outcome.ts partialTotal).
 * Sold = charged - late. Refund records are NOT part of Sold; Net profit takes the ones beyond returned goods off as its own line.
 */
export const SOLD_ORDERS = Prisma.sql`
  SELECT o.id, o.status::text AS status, o."userId", o.phone, COALESCE(o."outcomeAt", h.at, o."placedAt") AS at,
    (COALESCE(o."outcomeAt", h.at, o."placedAt") AT TIME ZONE 'Asia/Dhaka')::date AS day,
    round(o."grandTotal" * 100)::bigint AS ordered,
    round(COALESCE(o."outcomeTotal", o."grandTotal") * 100)::bigint AS charged,
    ${lateReturnMinor(Prisma.sql`o`)} AS late
  FROM "Order" o
  LEFT JOIN LATERAL (SELECT max(s."createdAt") AS at FROM "OrderStatusHistory" s WHERE s."orderId" = o.id AND s."toStatus" = o.status) h ON true
  WHERE o.status IN ('DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED')`;
export const SOLD = Prisma.sql`greatest(x.charged - x.late, 0)`;

/** The value sold by Delivered and Partial delivery orders whose delivery day is from..to (Bangladesh days, inclusive), as a 2-place string. */
export async function soldBetween(db: Pick<PrismaService, '$queryRaw'>, from: string, to: string) {
  const [r] = await db.$queryRaw<{ sold: string }[]>(Prisma.sql`
    WITH x AS (${SOLD_ORDERS})
    SELECT COALESCE(sum(${SOLD}), 0)::text AS sold FROM x
    WHERE x.status IN ('DELIVERED', 'PARTIAL_DELIVERY') AND x.day BETWEEN ${from}::date AND ${to}::date`);
  return fromMinor(Number(r.sold));
}
