-- CreateEnum
CREATE TYPE "PartnerKind" AS ENUM ('IN_HOUSE', 'COURIER');

-- AlterTable
ALTER TABLE "PoliceStation" ADD COLUMN     "deliveryPartnerId" TEXT;

-- AlterTable
ALTER TABLE "Zone" ADD COLUMN     "deliveryPartnerId" TEXT;

-- CreateTable
CREATE TABLE "DeliveryPartner" (
    "id" TEXT NOT NULL,
    "kind" "PartnerKind" NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "employeeId" TEXT,
    "courierCode" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "DeliveryPartner_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryPartner_employeeId_key" ON "DeliveryPartner"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryPartner_courierCode_key" ON "DeliveryPartner"("courierCode");

-- CreateIndex
CREATE INDEX "DeliveryPartner_kind_isActive_idx" ON "DeliveryPartner"("kind", "isActive");

-- AddForeignKey
ALTER TABLE "DeliveryPartner" ADD CONSTRAINT "DeliveryPartner_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PoliceStation" ADD CONSTRAINT "PoliceStation_deliveryPartnerId_fkey" FOREIGN KEY ("deliveryPartnerId") REFERENCES "DeliveryPartner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Zone" ADD CONSTRAINT "Zone_deliveryPartnerId_fkey" FOREIGN KEY ("deliveryPartnerId") REFERENCES "DeliveryPartner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The courier Delivery partner every shop starts with; its Consignments arrive with the Pathao tickets.
INSERT INTO "DeliveryPartner" ("id", "kind", "name", "courierCode", "updatedAt")
VALUES ('partner_pathao', 'COURIER', 'Pathao', 'PATHAO', CURRENT_TIMESTAMP)
ON CONFLICT ("courierCode") DO NOTHING;
