-- A reduced checkout hold can release and retake units in one transaction.
-- Forget a dismissal only if the shortage is gone at commit.
CREATE FUNCTION reset_shortage_dismissal() RETURNS trigger AS $$
BEGIN
    DELETE FROM "PurchasePlanLine" l USING "Inventory" i
    WHERE i."variantId" = NEW."variantId" AND l."variantId" = i."variantId"
      AND l."productRequestId" IS NULL AND l.source = 'AUTO' AND l.status = 'REMOVED'
      AND (NOT i."trackInventory" OR i.quantity > coalesce(i."lowStockThreshold", 5));
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER reset_shortage_dismissal AFTER UPDATE ON "Inventory"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (OLD."trackInventory" AND OLD.quantity <= coalesce(OLD."lowStockThreshold", 5)
    AND (NOT NEW."trackInventory" OR NEW.quantity > coalesce(NEW."lowStockThreshold", 5)))
EXECUTE FUNCTION reset_shortage_dismissal();

DELETE FROM "PurchasePlanLine" l USING "Inventory" i
WHERE l."variantId" = i."variantId" AND l."productRequestId" IS NULL AND l.source = 'AUTO' AND l.status = 'REMOVED'
  AND (NOT i."trackInventory" OR i.quantity > coalesce(i."lowStockThreshold", 5));
