-- Older Pathao intake recorded kept units but left the full sale on the order.
-- Match outcome.ts: round each line, then the discount, to the nearest poisha.
-- Numeric div with half the denominator added avoids rounding the ratio first.
WITH splits AS (
  SELECT o.id,
         sum(div(i."lineTotal" * 100 * i."keptQuantity" + i.quantity / 2.0, NULLIF(i.quantity, 0))) / 100 AS kept
  FROM "Order" o
  JOIN "Consignment" c ON c."orderId" = o.id AND c.state = 'BOOKED' AND c."consignmentId" IS NOT NULL
  JOIN "OrderItem" i ON i."orderId" = o.id
  WHERE o.status = 'PARTIAL_DELIVERY' AND o."outcomeTotal" IS NULL
  GROUP BY o.id
  HAVING bool_and(i.quantity > 0 AND i."keptQuantity" IS NOT NULL AND i."keptQuantity" BETWEEN 0 AND i.quantity)
     AND sum(i."keptQuantity") > 0 AND sum(i."keptQuantity") < sum(i.quantity)
), settled AS (
  UPDATE "Order" o
  SET "outcomeTotal" = s.kept - CASE WHEN o.subtotal > 0 THEN
        div(o."discountTotal" * 100 * s.kept + o.subtotal / 2, o.subtotal) / 100 ELSE 0 END
        + o."shippingTotal" + o."packagingTotal" + o."taxTotal",
      "updatedAt" = now()
  FROM splits s
  WHERE o.id = s.id AND o.status = 'PARTIAL_DELIVERY' AND o."outcomeTotal" IS NULL
  RETURNING o.id, o."paymentMethod", o."outcomeTotal", o."userId", o."grandTotal"
), payments AS (
  UPDATE "Payment" p SET amount = s."outcomeTotal", "updatedAt" = now()
  FROM settled s WHERE p."orderId" = s.id AND p.provider = 'cod' AND s."paymentMethod" = 'cod'
), reductions AS (
  SELECT "userId", sum("grandTotal" - "outcomeTotal") AS amount FROM settled GROUP BY "userId"
)
UPDATE "User" u SET "totalSpent" = greatest(u."totalSpent" - r.amount, 0)
FROM reductions r WHERE u.id = r."userId" AND NOT u."isStaff";
