-- AlterTable
ALTER TABLE "SupplierPayment" ADD COLUMN     "reversalOfId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "SupplierPayment_reversalOfId_key" ON "SupplierPayment"("reversalOfId");

-- AddForeignKey
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "SupplierPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
