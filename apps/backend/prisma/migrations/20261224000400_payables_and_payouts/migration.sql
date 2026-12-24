-- AlterTable
ALTER TABLE "PathaoPayoutLine" ADD COLUMN     "depositTransactionId" TEXT;

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "creditDays" INTEGER;

-- AlterTable
ALTER TABLE "SupplierPayment" ADD COLUMN     "accountId" TEXT;

-- CreateIndex
CREATE INDEX "PathaoPayoutLine_depositTransactionId_idx" ON "PathaoPayoutLine"("depositTransactionId");

-- CreateIndex
CREATE INDEX "PathaoPayoutLine_createdAt_idx" ON "PathaoPayoutLine"("createdAt");

-- CreateIndex
CREATE INDEX "SupplierPayment_paidAt_idx" ON "SupplierPayment"("paidAt");

-- AddForeignKey
ALTER TABLE "PathaoPayoutLine" ADD CONSTRAINT "PathaoPayoutLine_depositTransactionId_fkey" FOREIGN KEY ("depositTransactionId") REFERENCES "AccountTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Supplier" ADD CONSTRAINT "Supplier_creditDays_range" CHECK ("creditDays" IS NULL OR "creditDays" BETWEEN 0 AND 365);
