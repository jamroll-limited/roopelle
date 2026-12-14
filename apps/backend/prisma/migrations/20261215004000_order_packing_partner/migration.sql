ALTER TABLE "Order" ADD COLUMN "packingPartnerId" TEXT;
ALTER TABLE "Order" ADD CONSTRAINT "Order_packingPartnerId_fkey" FOREIGN KEY ("packingPartnerId") REFERENCES "DeliveryPartner"("id") ON DELETE SET NULL ON UPDATE CASCADE;
