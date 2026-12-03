-- A product may override the store's returns summary and rules. Null keeps the store settings.
ALTER TABLE "Product" ADD COLUMN "returnWindow" TEXT;
ALTER TABLE "Product" ADD COLUMN "returnRules" TEXT;
