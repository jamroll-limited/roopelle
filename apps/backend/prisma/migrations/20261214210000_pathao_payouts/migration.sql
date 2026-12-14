-- AlterEnum
ALTER TYPE "PartnerLedgerKind" ADD VALUE 'COD_FEE';
ALTER TYPE "PartnerLedgerKind" ADD VALUE 'PATHAO_PAYOUT';

-- CreateEnum
CREATE TYPE "PathaoPayoutSource" AS ENUM ('WEBHOOK', 'FILE');

-- AlterTable
ALTER TABLE "Consignment" ADD COLUMN     "deliveredAt" TIMESTAMPTZ(3),
ADD COLUMN     "totalFee" DECIMAL(12,2);

-- Consignments already delivered before this column existed: the newest Pathao event is the best time we have.
UPDATE "Consignment" c SET "deliveredAt" = c."lastEventAt"
FROM "Order" o
WHERE o."id" = c."orderId" AND o."status" IN ('DELIVERED', 'PARTIAL_DELIVERY') AND c."lastEventAt" IS NOT NULL;

-- CreateTable
CREATE TABLE "PathaoPayoutLine" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "consignmentId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "source" "PathaoPayoutSource" NOT NULL,
    "collected" DECIMAL(12,2) NOT NULL,
    "deliveryCharge" DECIMAL(12,2) NOT NULL,
    "codFee" DECIMAL(12,2) NOT NULL,
    "payout" DECIMAL(12,2) NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PathaoPayoutLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PathaoPayoutLine_amounts_check" CHECK ("collected" >= 0 AND "deliveryCharge" >= 0 AND "codFee" >= 0)
);

-- CreateTable
CREATE TABLE "PathaoPayoutIssue" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "invoiceId" TEXT,
    "consignmentId" TEXT,
    "source" "PathaoPayoutSource" NOT NULL,
    "reason" TEXT NOT NULL,
    "row" JSONB,
    "resolvedAt" TIMESTAMPTZ(3),
    "resolvedById" TEXT,
    "resolveNote" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PathaoPayoutIssue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PathaoPayoutLine_consignmentId_idx" ON "PathaoPayoutLine"("consignmentId");

-- CreateIndex
CREATE INDEX "PathaoPayoutLine_orderId_idx" ON "PathaoPayoutLine"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "PathaoPayoutLine_invoiceId_consignmentId_key" ON "PathaoPayoutLine"("invoiceId", "consignmentId");

-- CreateIndex
CREATE UNIQUE INDEX "PathaoPayoutIssue_key_key" ON "PathaoPayoutIssue"("key");

-- CreateIndex
CREATE INDEX "PathaoPayoutIssue_resolvedAt_createdAt_idx" ON "PathaoPayoutIssue"("resolvedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PathaoPayoutIssue_consignmentId_idx" ON "PathaoPayoutIssue"("consignmentId");

-- AddForeignKey
ALTER TABLE "PathaoPayoutLine" ADD CONSTRAINT "PathaoPayoutLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PathaoPayoutLine" ADD CONSTRAINT "PathaoPayoutLine_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PathaoPayoutIssue" ADD CONSTRAINT "PathaoPayoutIssue_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
