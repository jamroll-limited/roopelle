CREATE TABLE "PurchaseIssue" (
    "id" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "requestedQuantity" INTEGER NOT NULL,
    "availableQuantity" INTEGER NOT NULL,
    "maxUnitPrice" DECIMAL(12,2) NOT NULL,
    "quotedUnitPrice" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "purchaseId" TEXT,

    CONSTRAINT "PurchaseIssue_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PurchaseIssue_quantities_check" CHECK ("requestedQuantity" BETWEEN 1 AND 1000000 AND "availableQuantity" BETWEEN 0 AND 1000000),
    CONSTRAINT "PurchaseIssue_prices_check" CHECK ("maxUnitPrice" >= 0 AND "quotedUnitPrice" >= 0),
    CONSTRAINT "PurchaseIssue_difference_check" CHECK ("availableQuantity" < "requestedQuantity" OR "quotedUnitPrice" <> "maxUnitPrice"),
    CONSTRAINT "PurchaseIssue_stock_check" CHECK ("availableQuantity" > 0 OR "purchaseId" IS NULL),
    CONSTRAINT "PurchaseIssue_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseIssue_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PurchaseIssue_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "PurchaseIssue_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "PurchaseIssue_purchaseId_key" ON "PurchaseIssue"("purchaseId");
CREATE INDEX "PurchaseIssue_createdAt_idx" ON "PurchaseIssue"("createdAt");
CREATE INDEX "PurchaseIssue_supplierId_createdAt_idx" ON "PurchaseIssue"("supplierId", "createdAt");
CREATE INDEX "PurchaseIssue_variantId_createdAt_idx" ON "PurchaseIssue"("variantId", "createdAt");
CREATE INDEX "PurchaseIssue_createdById_createdAt_idx" ON "PurchaseIssue"("createdById", "createdAt");
