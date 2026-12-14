-- CreateEnum
CREATE TYPE "ReturnStatus" AS ENUM ('OPEN', 'CHECKED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "StockMovementKind" ADD VALUE 'RETURN';
ALTER TYPE "StockMovementKind" ADD VALUE 'SUPPLIER_RETURN';

-- AlterTable
ALTER TABLE "Adjustment" ADD COLUMN     "unfitItemId" TEXT;

-- CreateTable
CREATE TABLE "Return" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" "ReturnStatus" NOT NULL DEFAULT 'OPEN',
    "late" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkedById" TEXT,
    "checkedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Return_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnLine" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "fitQuantity" INTEGER,
    "unfitQuantity" INTEGER,
    "missingQuantity" INTEGER,
    "opened" BOOLEAN NOT NULL DEFAULT false,
    "unfitReason" TEXT,

    CONSTRAINT "ReturnLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnfitItem" (
    "id" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "returnLineId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "remaining" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnfitItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierReturn" (
    "id" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "unfitItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitCost" DECIMAL(12,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierReturn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Return_status_createdAt_idx" ON "Return"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Return_orderId_idx" ON "Return"("orderId");

-- CreateIndex
CREATE INDEX "ReturnLine_returnId_idx" ON "ReturnLine"("returnId");

-- CreateIndex
CREATE INDEX "ReturnLine_orderItemId_idx" ON "ReturnLine"("orderItemId");

-- CreateIndex
CREATE INDEX "UnfitItem_remaining_createdAt_idx" ON "UnfitItem"("remaining", "createdAt");

-- CreateIndex
CREATE INDEX "UnfitItem_batchId_idx" ON "UnfitItem"("batchId");

-- CreateIndex
CREATE INDEX "UnfitItem_returnLineId_idx" ON "UnfitItem"("returnLineId");

-- CreateIndex
CREATE INDEX "SupplierReturn_supplierId_createdAt_idx" ON "SupplierReturn"("supplierId", "createdAt");

-- CreateIndex
CREATE INDEX "SupplierReturn_unfitItemId_idx" ON "SupplierReturn"("unfitItemId");

-- CreateIndex
CREATE INDEX "Adjustment_unfitItemId_idx" ON "Adjustment"("unfitItemId");

-- AddForeignKey
ALTER TABLE "Adjustment" ADD CONSTRAINT "Adjustment_unfitItemId_fkey" FOREIGN KEY ("unfitItemId") REFERENCES "UnfitItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Return" ADD CONSTRAINT "Return_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Return" ADD CONSTRAINT "Return_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Return" ADD CONSTRAINT "Return_checkedById_fkey" FOREIGN KEY ("checkedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLine" ADD CONSTRAINT "ReturnLine_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "Return"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnLine" ADD CONSTRAINT "ReturnLine_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnfitItem" ADD CONSTRAINT "UnfitItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnfitItem" ADD CONSTRAINT "UnfitItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnfitItem" ADD CONSTRAINT "UnfitItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnfitItem" ADD CONSTRAINT "UnfitItem_returnLineId_fkey" FOREIGN KEY ("returnLineId") REFERENCES "ReturnLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierReturn" ADD CONSTRAINT "SupplierReturn_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierReturn" ADD CONSTRAINT "SupplierReturn_unfitItemId_fkey" FOREIGN KEY ("unfitItemId") REFERENCES "UnfitItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierReturn" ADD CONSTRAINT "SupplierReturn_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A quantity is received and checked once: an order line has at most one open Return line. Prisma cannot express a partial unique index, so it is raw SQL; ReturnLine.open mirrors the Return being open and the check clears it.
CREATE UNIQUE INDEX "ReturnLine_open_item" ON "ReturnLine"("orderItemId") WHERE "open";

-- Quantities stay sane even under concurrent requests.
ALTER TABLE "ReturnLine" ADD CONSTRAINT "ReturnLine_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "ReturnLine" ADD CONSTRAINT "ReturnLine_check_within_quantity" CHECK ("fitQuantity" IS NULL OR ("fitQuantity" >= 0 AND "unfitQuantity" >= 0 AND "missingQuantity" >= 0 AND "fitQuantity" + "unfitQuantity" + "missingQuantity" = "quantity"));
ALTER TABLE "UnfitItem" ADD CONSTRAINT "UnfitItem_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "UnfitItem" ADD CONSTRAINT "UnfitItem_remaining_within_quantity" CHECK ("remaining" >= 0 AND "remaining" <= "quantity");
ALTER TABLE "SupplierReturn" ADD CONSTRAINT "SupplierReturn_quantity_positive" CHECK ("quantity" > 0);

-- Late returns: whether a Return can be received for a Delivered order. Off by default (a Delivered order refuses returns); edited in App settings. Databases that already exist get the default here; the seed adds it to new ones.
INSERT INTO "Setting" ("key", "value", "updatedAt")
VALUES ('returns.late', 'false'::jsonb, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
