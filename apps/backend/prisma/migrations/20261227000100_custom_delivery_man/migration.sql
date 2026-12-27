-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "customDeliveryPartnerId" TEXT,
ADD COLUMN     "customDeliveryManName" TEXT,
ADD COLUMN     "customDeliveryManPhone" TEXT,
ADD COLUMN     "customDeliveryManNote" TEXT;

-- CreateIndex
CREATE INDEX "Order_customDeliveryPartnerId_idx" ON "Order"("customDeliveryPartnerId");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_customDeliveryPartnerId_fkey" FOREIGN KEY ("customDeliveryPartnerId") REFERENCES "DeliveryPartner"("id") ON DELETE SET NULL ON UPDATE CASCADE;
