-- CreateEnum
CREATE TYPE "PurchasePlanLineStatus" AS ENUM ('OPEN', 'DONE', 'REMOVED');

-- CreateEnum
CREATE TYPE "PurchasePlanLineSource" AS ENUM ('AUTO', 'MANUAL');

-- CreateTable
CREATE TABLE "PurchasePlanLine" (
    "id" TEXT NOT NULL,
    "variantId" TEXT,
    "productRequestId" TEXT,
    "label" TEXT,
    "quantity" INTEGER NOT NULL,
    "note" TEXT,
    "status" "PurchasePlanLineStatus" NOT NULL DEFAULT 'OPEN',
    "source" "PurchasePlanLineSource" NOT NULL,
    "purchaseId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PurchasePlanLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PurchasePlanLine_status_createdAt_idx" ON "PurchasePlanLine"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PurchasePlanLine_variantId_idx" ON "PurchasePlanLine"("variantId");

-- CreateIndex
CREATE INDEX "PurchasePlanLine_productRequestId_idx" ON "PurchasePlanLine"("productRequestId");

-- CreateIndex
CREATE INDEX "PurchasePlanLine_purchaseId_idx" ON "PurchasePlanLine"("purchaseId");

-- AddForeignKey
ALTER TABLE "PurchasePlanLine" ADD CONSTRAINT "PurchasePlanLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchasePlanLine" ADD CONSTRAINT "PurchasePlanLine_productRequestId_fkey" FOREIGN KEY ("productRequestId") REFERENCES "ProductRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchasePlanLine" ADD CONSTRAINT "PurchasePlanLine_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchasePlanLine" ADD CONSTRAINT "PurchasePlanLine_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One OPEN line per variant (a line behind a Product request is counted by its request instead) and one OPEN line per Product request,
-- so a refresh or a second Employee adding the same thing cannot list it twice.
CREATE UNIQUE INDEX "PurchasePlanLine_open_variant" ON "PurchasePlanLine" ("variantId") WHERE "status" = 'OPEN' AND "variantId" IS NOT NULL AND "productRequestId" IS NULL;
CREATE UNIQUE INDEX "PurchasePlanLine_open_request" ON "PurchasePlanLine" ("productRequestId") WHERE "status" = 'OPEN' AND "productRequestId" IS NOT NULL;

-- A line always names something to buy, in a quantity of at least one; a DONE line always names its Purchase.
ALTER TABLE "PurchasePlanLine" ADD CONSTRAINT "PurchasePlanLine_names_something" CHECK ("variantId" IS NOT NULL OR "productRequestId" IS NOT NULL OR btrim(coalesce("label", '')) <> '');
ALTER TABLE "PurchasePlanLine" ADD CONSTRAINT "PurchasePlanLine_quantity_positive" CHECK ("quantity" >= 1);
ALTER TABLE "PurchasePlanLine" ADD CONSTRAINT "PurchasePlanLine_done_has_purchase" CHECK ("status" <> 'DONE' OR "purchaseId" IS NOT NULL);
