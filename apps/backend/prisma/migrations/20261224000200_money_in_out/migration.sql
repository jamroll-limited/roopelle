-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED');

-- AlterTable
ALTER TABLE "Advance" ADD COLUMN     "accountId" TEXT,
ADD COLUMN     "proofKey" TEXT,
ADD COLUMN     "senderPhone" TEXT;

-- AlterTable
ALTER TABLE "PartnerPayment" ADD COLUMN     "accountId" TEXT,
ADD COLUMN     "method" "MoneyMethod" NOT NULL DEFAULT 'CASH',
ADD COLUMN     "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "reference" TEXT;

-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "accountId" TEXT,
ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMPTZ(3),
ADD COLUMN     "cancelledById" TEXT,
ADD COLUMN     "paidAt" TIMESTAMPTZ(3),
ADD COLUMN     "paidById" TEXT,
ADD COLUMN     "status" "RefundStatus" NOT NULL DEFAULT 'PAID',
ALTER COLUMN "reference" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "PartnerPayment_receivedAt_idx" ON "PartnerPayment"("receivedAt");

-- CreateIndex
CREATE INDEX "Refund_status_createdAt_idx" ON "Refund"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paidById_fkey" FOREIGN KEY ("paidById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerPayment" ADD CONSTRAINT "PartnerPayment_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Money already on record was received when it was entered, and every Refund record so far was money already given back.
UPDATE "PartnerPayment" SET "receivedAt" = "createdAt";
UPDATE "Refund" SET "paidAt" = "createdAt", "paidById" = "createdById";
-- A paid Refund names its transfer; a cancelled one says when and why.
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_status_fields" CHECK (
  ("status" <> 'PAID' OR "reference" IS NOT NULL)
  AND ("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL)
  AND ("status" <> 'CANCELLED' OR length(btrim("cancelReason")) > 0)
);
