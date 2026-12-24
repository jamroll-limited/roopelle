-- Stock is always tracked from now on. Turns tracking on for every Inventory row, then recomputes
-- each row's stockStatus and each product's inStock from on-hand, the same way the app does
-- (StockService.post and AggregateService.refreshProduct). Safe to run more than once.

-- 1. Track every row.
UPDATE "Inventory" SET "trackInventory" = true, "updatedAt" = now() WHERE "trackInventory" = false;

-- 2. Status from on-hand: only rows whose status is wrong change.
UPDATE "Inventory" i
SET "stockStatus" = s.status, "updatedAt" = now()
FROM (
  SELECT "variantId",
    (CASE WHEN "quantity" > 0 THEN 'IN_STOCK' WHEN "allowBackorder" THEN 'ON_BACKORDER' ELSE 'OUT_OF_STOCK' END)::"StockStatus" AS status
  FROM "Inventory"
) s
WHERE s."variantId" = i."variantId" AND i."stockStatus" IS DISTINCT FROM s.status;

-- 3. A product is in stock when an active variation has on-hand above zero or allows backorders.
UPDATE "Product" p
SET "inStock" = s.in_stock
FROM (
  SELECT p2.id,
    EXISTS (
      SELECT 1 FROM "ProductVariant" v JOIN "Inventory" i ON i."variantId" = v.id
      WHERE v."productId" = p2.id AND v."isActive" AND (i."quantity" > 0 OR i."allowBackorder")
    ) AS in_stock
  FROM "Product" p2
) s
WHERE s.id = p.id AND p."inStock" IS DISTINCT FROM s.in_stock;
