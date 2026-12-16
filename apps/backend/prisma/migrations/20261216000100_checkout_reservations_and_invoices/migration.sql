BEGIN;

-- Opening batches already contain the net balance. Pair each reservation with
-- its opening units so the ledger reflects the sale without changing on-hand.
INSERT INTO "StockMovement" (id, "variantId", "batchId", kind, quantity, "referenceType", "referenceId", note)
SELECT 'legacy_' || kind || '_' || r."movementId", r."variantId", 'opening_' || r."variantId",
       kind::"StockMovementKind", CASE WHEN kind = 'SALE' THEN -r.quantity ELSE r.quantity END,
       CASE WHEN kind = 'SALE' THEN 'order' END, CASE WHEN kind = 'SALE' THEN r."orderId" END,
       'Reserved at checkout before the stock ledger'
FROM "_LegacyCheckoutReservation" r
JOIN "Order" o ON o.id = r."orderId" AND NOT o."stockReleased"
CROSS JOIN (VALUES ('OPENING'), ('SALE')) AS entries(kind)
WHERE NOT EXISTS (
    SELECT 1 FROM "StockMovement" m WHERE m."referenceType" = 'order' AND m."referenceId" = r."orderId"
      AND m."variantId" = r."variantId" AND m.kind IN ('SALE', 'CANCEL')
)
ORDER BY r."movementId", kind;
DROP TABLE "_LegacyCheckoutReservation";

-- Processing became Confirmed. Only orders still awaiting packing or handover
-- need a number; never renumber an existing invoice or rewind the counter.
INSERT INTO "Counter" (key, value) SELECT 'invoice', coalesce(max("invoiceNumber"), 0) FROM "Order"
ON CONFLICT (key) DO UPDATE SET value = greatest("Counter".value, excluded.value);

WITH missing AS (
    SELECT id, row_number() OVER (ORDER BY number) AS offset_no FROM "Order"
    WHERE status IN ('CONFIRMED', 'PACKED') AND "invoiceNumber" IS NULL
), numbered AS (
    UPDATE "Order" o SET "invoiceNumber" = c.value + missing.offset_no
    FROM missing, "Counter" c WHERE o.id = missing.id AND c.key = 'invoice'
    RETURNING o."invoiceNumber"
)
UPDATE "Counter" SET value = value + (SELECT count(*) FROM numbered) WHERE key = 'invoice';

COMMIT;
