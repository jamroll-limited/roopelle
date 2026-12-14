-- CreateEnum
CREATE TYPE "ConsignmentState" AS ENUM ('STARTED', 'BOOKED', 'FAILED', 'TIMED_OUT');

-- AlterTable
ALTER TABLE "PoliceStation" ADD COLUMN     "pathaoAreaId" INTEGER,
ADD COLUMN     "pathaoCityId" INTEGER,
ADD COLUMN     "pathaoZoneId" INTEGER;

-- CreateTable
CREATE TABLE "PathaoCity" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "PathaoCity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PathaoZone" (
    "id" INTEGER NOT NULL,
    "cityId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "PathaoZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PathaoArea" (
    "id" INTEGER NOT NULL,
    "zoneId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "homeDeliveryAvailable" BOOLEAN NOT NULL DEFAULT true,
    "pickupAvailable" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "PathaoArea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Consignment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "state" "ConsignmentState" NOT NULL DEFAULT 'STARTED',
    "consignmentId" TEXT,
    "trackingUrl" TEXT,
    "pathaoStatus" TEXT,
    "failureReason" TEXT,
    "needsStaffCheck" BOOLEAN NOT NULL DEFAULT false,
    "staffCheckNote" TEXT,
    "deliveryFee" DECIMAL(12,2),
    "collectedAmount" DECIMAL(12,2),
    "amountToCollect" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "lastEventAt" TIMESTAMPTZ(3),
    "invoiceId" TEXT,
    "bookedAt" TIMESTAMPTZ(3),
    "bookedById" TEXT,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Consignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PathaoWebhookEvent" (
    "id" TEXT NOT NULL,
    "consignmentId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PathaoWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PathaoZone_cityId_idx" ON "PathaoZone"("cityId");

-- CreateIndex
CREATE INDEX "PathaoArea_zoneId_idx" ON "PathaoArea"("zoneId");

-- CreateIndex
CREATE UNIQUE INDEX "Consignment_orderId_key" ON "Consignment"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Consignment_consignmentId_key" ON "Consignment"("consignmentId");

-- CreateIndex
CREATE INDEX "Consignment_state_needsStaffCheck_idx" ON "Consignment"("state", "needsStaffCheck");

-- CreateIndex
CREATE UNIQUE INDEX "PathaoWebhookEvent_consignmentId_event_updatedAt_key" ON "PathaoWebhookEvent"("consignmentId", "event", "updatedAt");

-- AddForeignKey
ALTER TABLE "PathaoZone" ADD CONSTRAINT "PathaoZone_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "PathaoCity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PathaoArea" ADD CONSTRAINT "PathaoArea_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "PathaoZone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consignment" ADD CONSTRAINT "Consignment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consignment" ADD CONSTRAINT "Consignment_bookedById_fkey" FOREIGN KEY ("bookedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
