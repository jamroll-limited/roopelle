-- CreateEnum
CREATE TYPE "StockMovementKind" AS ENUM ('OPENING', 'SALE', 'CANCEL', 'IMPORT');

-- CreateTable
CREATE TABLE "StockBatch" (
    "id" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "expiresAt" DATE,
    "unitCost" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "supplierId" TEXT,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "seq" SERIAL NOT NULL,
    "id" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "kind" "StockMovementKind" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "note" TEXT,
    "actorId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockBatch_variantId_expiresAt_receivedAt_idx" ON "StockBatch"("variantId", "expiresAt", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "StockMovement_seq_key" ON "StockMovement"("seq");

-- CreateIndex
CREATE INDEX "StockMovement_variantId_seq_idx" ON "StockMovement"("variantId", "seq");

-- CreateIndex
CREATE INDEX "StockMovement_batchId_idx" ON "StockMovement"("batchId");

-- CreateIndex
CREATE INDEX "StockMovement_referenceType_referenceId_idx" ON "StockMovement"("referenceType", "referenceId");

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data: stock already on hand becomes one undated, zero-cost "OPENING" Batch per variant, carried by the
-- built-in "Opening stock" Supplier. On-hand totals do not change. A negative balance (an oversold backorder)
-- is not stock: it starts at zero. The old InventoryMovement history had no Batch and is not carried over.
UPDATE "Inventory" SET "quantity" = 0 WHERE "quantity" < 0;

-- Migration 05 created this Supplier; re-create it if a reset or re-seed removed it since.
INSERT INTO "Supplier" ("id", "name", "isSystem", "updatedAt")
VALUES ('supplier_opening_stock', 'Opening stock', true, CURRENT_TIMESTAMP) ON CONFLICT ("id") DO NOTHING;

INSERT INTO "StockBatch" ("id", "variantId", "code", "quantity", "supplierId")
SELECT 'opening_' || "variantId", "variantId", 'OPENING', "quantity", 'supplier_opening_stock' FROM "Inventory";

INSERT INTO "StockMovement" ("id", "variantId", "batchId", "kind", "quantity", "note")
SELECT 'opening_' || "variantId", "variantId", 'opening_' || "variantId", 'OPENING', "quantity", 'Stock on hand at go-live'
FROM "Inventory" WHERE "quantity" > 0 ORDER BY "variantId";

-- Stock can never go negative, whatever code writes it.
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_quantity_nonnegative" CHECK ("quantity" >= 0);
ALTER TABLE "Inventory" ADD CONSTRAINT "Inventory_quantity_nonnegative" CHECK ("quantity" >= 0);

-- DropForeignKey
ALTER TABLE "InventoryMovement" DROP CONSTRAINT "InventoryMovement_actorId_fkey";

-- DropForeignKey
ALTER TABLE "InventoryMovement" DROP CONSTRAINT "InventoryMovement_variantId_fkey";

-- DropTable
DROP TABLE "InventoryMovement";

-- DropEnum
DROP TYPE "InventoryReason";
