import type { AcceptanceRowDTO, HandoverReportDTO, HandoverReportRowDTO, ShipmentDayDTO, ShipmentReportDTO, ShipmentRowDTO } from '@roopelle/shared';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../infra/prisma.service.js';
import { orderNumber } from '../orders/orders.service.js';
import type { RangeInput } from './range.js';

/** Merchandise only, like partialTotal: prorate the kept lines, then the order discount. Late returns already changed keptQuantity. */
const merchandise = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT sum(round(i."lineTotal" * COALESCE(i."keptQuantity", i.quantity) / i.quantity, 2)) AS kept,
      bool_and(i."keptQuantity" IS NOT NULL) AS complete
    FROM "OrderItem" i WHERE i."orderId" = o.id
  ) lines ON true
  CROSS JOIN LATERAL (
    SELECT o.subtotal - o."discountTotal" AS original,
      CASE WHEN o.status = 'RETURNED' THEN 0
        WHEN o.status = 'PARTIAL_DELIVERY' AND o."outcomeTotal" IS NOT NULL THEN greatest(0, o."outcomeTotal" - o."shippingTotal" - o."packagingTotal" - o."taxTotal")
        WHEN o.status = 'PARTIAL_DELIVERY' AND NOT COALESCE(lines.complete, false) THEN NULL
        WHEN o.status IN ('DELIVERED', 'PARTIAL_DELIVERY') THEN lines.kept - COALESCE(round(o."discountTotal" * lines.kept / NULLIF(o.subtotal, 0), 2), 0)
      END AS delivered
  ) goods`;

export async function handovers(db: PrismaService, { from, to }: Required<RangeInput>, partnerId?: string): Promise<HandoverReportDTO> {
  const scope = Prisma.sql`h."deliveryDate" BETWEEN ${from}::date AND ${to}::date ${partnerId ? Prisma.sql`AND h."partnerId" = ${partnerId}` : Prisma.empty}`;
  const [partners, rows, handovers] = await Promise.all([
    db.deliveryPartner.findMany({ where: { kind: 'IN_HOUSE' }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.$queryRaw<HandoverReportRowDTO[]>(Prisma.sql`
      SELECT p.id AS "partnerId", p.name,
        count(DISTINCT COALESCE(o."userId", 'phone:' || o.phone)) FILTER (WHERE u."isStaff" IS NOT TRUE)::int AS customers,
        count(o."invoiceNumber")::int AS invoices, COALESCE(sum(o."discountTotal"), 0)::numeric(20,2)::text AS discount,
        COALESCE(sum(o."shippingTotal"), 0)::numeric(20,2)::text AS "deliveryCharge",
        COALESCE(sum(goods.delivered), 0)::numeric(20,2)::text AS delivered,
        COALESCE(sum(goods.original - goods.delivered), 0)::numeric(20,2)::text AS returned
      FROM "Handover" h JOIN "DeliveryPartner" p ON p.id = h."partnerId"
      LEFT JOIN "HandoverItem" hi ON hi."handoverId" = h.id AND NOT hi.flagged
      LEFT JOIN "Order" o ON o.id = hi."orderId" LEFT JOIN "User" u ON u.id = o."userId"
      ${merchandise}
      WHERE ${scope} GROUP BY p.id, p.name ORDER BY p.name, p.id`),
    // COD at acceptance, not today's payment status (a delivered COD order now reads PAID).
    partnerId ? db.$queryRaw<AcceptanceRowDTO[]>(Prisma.sql`
      WITH parcels AS (
        SELECT h.id, hi.id AS scan, hi.flagged,
          CASE WHEN o."paymentMethod" = 'cod' THEN greatest(0, o."grandTotal" - COALESCE((
            SELECT sum(a.amount) FROM "Advance" a WHERE a."orderId" = o.id AND a."verifiedAt" <= COALESCE(h."acceptedAt", now())
              AND (a."rejectedAt" IS NULL OR a."rejectedAt" > COALESCE(h."acceptedAt", now()))
          ), 0)) ELSE 0 END AS cod
        FROM "Handover" h LEFT JOIN "HandoverItem" hi ON hi."handoverId" = h.id LEFT JOIN "Order" o ON o.id = hi."orderId" WHERE ${scope}
      )
      SELECT h.id, h."deliveryDate"::text AS "deliveryDate", h.status::text, h."acceptedAt", count(p.scan)::int AS scanned,
        count(*) FILTER (WHERE p.flagged)::int AS flagged, sum(p.cod)::numeric(20,2)::text AS expected,
        sum(CASE WHEN h.status = 'ACCEPTED' AND NOT p.flagged THEN p.cod ELSE 0 END)::numeric(20,2)::text AS accepted,
        sum(CASE WHEN h.status = 'OPEN' OR p.flagged THEN p.cod ELSE 0 END)::numeric(20,2)::text AS difference
      FROM parcels p JOIN "Handover" h ON h.id = p.id GROUP BY h.id ORDER BY h."deliveryDate" DESC, h."createdAt" DESC`) : [],
  ]);
  return { from, to, partners, rows, handovers };
}

export interface ShipmentInput extends RangeInput { day?: string; status?: ShipmentRowDTO['status'] }

/** Pathao can report the whole fee before payment. Only a posted payout supplies the actual net paid. */
export async function pathao(db: PrismaService, { from, to }: Required<RangeInput>, f: ShipmentInput, exporting: boolean): Promise<ShipmentReportDTO> {
  const shipments = Prisma.sql`
    WITH booked AS (
      SELECT o."deliveryDate"::text AS day, o.id AS "orderId", o.number, c."consignmentId", c."pathaoStatus", COALESCE(p."invoiceId", c."invoiceId") AS "invoiceId",
        CASE WHEN o.status IN ('DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED') THEN o.status::text ELSE 'BOOKED' END AS status,
        c."amountToCollect" AS cod, COALESCE(p.collected, c."collectedAmount") AS collected, goods.original - goods.delivered AS returned,
        COALESCE(p."deliveryCharge" + p."codFee", c."totalFee") AS fees, p.payout,
        CASE o.status
          WHEN 'DELIVERED' THEN c."amountToCollect"
          WHEN 'RETURNED' THEN 0
          WHEN 'PARTIAL_DELIVERY' THEN CASE WHEN goods.delivered IS NOT NULL THEN greatest(0, c."amountToCollect" - (goods.original - goods.delivered)) END
        END AS due
      FROM "Consignment" c JOIN "Order" o ON o.id = c."orderId"
      LEFT JOIN "PathaoPayoutLine" p ON p."orderId" = o.id AND p."consignmentId" = c."consignmentId"
      ${merchandise}
      WHERE c.state = 'BOOKED' AND c."consignmentId" IS NOT NULL
        AND o."deliveryDate" BETWEEN ${from}::date AND ${to}::date ${f.day ? Prisma.sql`AND o."deliveryDate" = ${f.day}::date` : Prisma.empty}
    ), amounts AS (
      SELECT *, due - fees AS "expectedNet", payout - (due - fees) AS difference,
        CASE WHEN "invoiceId" IS NULL THEN 'UNSETTLED' WHEN payout IS NULL OR due IS NULL THEN 'INCOMPLETE' ELSE 'RECONCILED' END AS settlement
      FROM booked ${f.status ? Prisma.sql`WHERE status = ${f.status}` : Prisma.empty}
    )`;
  const rows = exporting ? [] : await db.$queryRaw<ShipmentDayDTO[]>(Prisma.sql`${shipments}
    SELECT day, count(*)::int AS shipments, count(difference)::int AS reconciled,
      count(*) FILTER (WHERE settlement = 'UNSETTLED')::int AS unsettled, count(*) FILTER (WHERE settlement = 'INCOMPLETE')::int AS incomplete,
      sum(cod)::numeric(20,2)::text AS cod, sum(collected)::numeric(20,2)::text AS collected, sum(returned)::numeric(20,2)::text AS returned,
      sum(fees)::numeric(20,2)::text AS fees, (sum("expectedNet") FILTER (WHERE difference IS NOT NULL))::numeric(20,2)::text AS "expectedNet",
      (sum(payout) FILTER (WHERE difference IS NOT NULL))::numeric(20,2)::text AS payout, sum(difference)::numeric(20,2)::text AS difference
    FROM amounts GROUP BY day ORDER BY day DESC`);
  const details = !exporting && !f.day ? [] : await db.$queryRaw<(Omit<ShipmentRowDTO, 'orderNumber'> & { number: number })[]>(Prisma.sql`${shipments}
    SELECT day, "orderId", number, "consignmentId", status, "pathaoStatus", "invoiceId", settlement,
      cod::numeric(12,2)::text, collected::numeric(12,2)::text, returned::numeric(12,2)::text, fees::numeric(14,2)::text,
      "expectedNet"::numeric(14,2)::text, payout::numeric(12,2)::text, difference::numeric(14,2)::text
    FROM amounts ORDER BY day DESC, number DESC`);
  return { from, to, rows, consignments: details.map(({ number, ...x }) => ({ ...x, orderNumber: orderNumber(number) })) };
}

export function shipmentTable(r: ShipmentReportDTO) {
  return {
    head: ['Delivery date', 'Consignment', 'Order', 'Status', 'Pathao status', 'COD', 'Collected', 'Returned', 'Invoice', 'Settlement', 'Fees', 'Expected net', 'Payout', 'Difference'],
    rows: r.consignments.map((s) => [s.day, s.consignmentId, s.orderNumber, s.status, s.pathaoStatus, s.cod, s.collected, s.returned, s.invoiceId, s.settlement, s.fees, s.expectedNet, s.payout, s.difference]),
  };
}
