-- Must precede stock_batches: that migration drops InventoryMovement. On databases
-- already past the drop, only a reviewed snapshot from a pre-upgrade backup can
-- distinguish real deductions from untracked items and backorders.
CREATE TABLE IF NOT EXISTS "_LegacyCheckoutReservation" (
    "movementId" TEXT PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0)
);

DO $$
BEGIN
    IF to_regclass('"InventoryMovement"') IS NOT NULL THEN
        -- The closing balance includes every receipt and cancellation. Only its
        -- negative part is still owed; charge that debt to the newest holds first.
        WITH holds AS (
            SELECT m.id, o.id AS "orderId", m."variantId", -m.delta AS requested,
                   least(i.quantity, 0) + sum(-m.delta) OVER (
                       PARTITION BY m."variantId" ORDER BY m."createdAt" DESC, o.number DESC, m.id DESC
                       ROWS UNBOUNDED PRECEDING
                   ) AS covered
            FROM "InventoryMovement" m
            JOIN "Inventory" i ON i."variantId" = m."variantId" AND i."trackInventory"
            JOIN "Order" o ON o.id = m."referenceId" AND NOT o."stockReleased"
            WHERE m.reason = 'ORDER_PLACED' AND m."referenceType" = 'order' AND m.delta < 0
        )
        INSERT INTO "_LegacyCheckoutReservation" ("movementId", "orderId", "variantId", quantity)
        SELECT id, "orderId", "variantId", least(requested, covered) FROM holds WHERE covered > 0;
    END IF;
END $$;
