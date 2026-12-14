-- CreateEnum
CREATE TYPE "HandoverStatus" AS ENUM ('OPEN', 'ACCEPTED');

-- CreateTable
CREATE TABLE "Handover" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "deliveryDate" DATE NOT NULL,
    "status" "HandoverStatus" NOT NULL DEFAULT 'OPEN',
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMPTZ(3),
    "acceptedById" TEXT,

    CONSTRAINT "Handover_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HandoverItem" (
    "id" TEXT NOT NULL,
    "handoverId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "scannedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scannedById" TEXT,
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "flagReason" TEXT,
    "flaggedAt" TIMESTAMPTZ(3),

    CONSTRAINT "HandoverItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Handover_status_createdAt_idx" ON "Handover"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Handover_partnerId_status_createdAt_idx" ON "Handover"("partnerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "HandoverItem_orderId_idx" ON "HandoverItem"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "HandoverItem_handoverId_orderId_key" ON "HandoverItem"("handoverId", "orderId");

-- One open parcel per order: the same order can never sit in two Handovers at once, even under concurrent scans.
CREATE UNIQUE INDEX "HandoverItem_one_open" ON "HandoverItem"("orderId") WHERE "open";

-- AddForeignKey
ALTER TABLE "Handover" ADD CONSTRAINT "Handover_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "DeliveryPartner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Handover" ADD CONSTRAINT "Handover_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Handover" ADD CONSTRAINT "Handover_acceptedById_fkey" FOREIGN KEY ("acceptedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverItem" ADD CONSTRAINT "HandoverItem_handoverId_fkey" FOREIGN KEY ("handoverId") REFERENCES "Handover"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverItem" ADD CONSTRAINT "HandoverItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HandoverItem" ADD CONSTRAINT "HandoverItem_scannedById_fkey" FOREIGN KEY ("scannedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
