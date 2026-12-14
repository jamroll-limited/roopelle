-- CreateEnum
CREATE TYPE "MoneyMethod" AS ENUM ('BKASH', 'NAGAD', 'BANK', 'CASH');

-- CreateEnum
CREATE TYPE "AdvanceStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED');

-- CreateTable
CREATE TABLE "Advance" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "method" "MoneyMethod" NOT NULL,
    "transactionId" TEXT NOT NULL,
    "txKey" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "AdvanceStatus" NOT NULL DEFAULT 'PENDING',
    "createdById" TEXT,
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMPTZ(3),
    "rejectedById" TEXT,
    "rejectedAt" TIMESTAMPTZ(3),
    "rejectReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Advance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "MoneyMethod" NOT NULL,
    "reference" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Advance_txKey_key" ON "Advance"("txKey");

-- CreateIndex
CREATE INDEX "Advance_orderId_idx" ON "Advance"("orderId");

-- CreateIndex
CREATE INDEX "Advance_status_createdAt_idx" ON "Advance"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Refund_orderId_idx" ON "Refund"("orderId");

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- An Advance or a Refund of zero or less says nothing.
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_amount_positive" CHECK ("amount" > 0);
-- A pending Advance has no verifier, rejecter, times or reason. A verified one says who and when. A rejected one says who, when and why, and keeps who verified it when Accounts took a verification back.
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_status_fields" CHECK (
  ("status" = 'PENDING' AND "verifiedById" IS NULL AND "verifiedAt" IS NULL AND "rejectedById" IS NULL AND "rejectedAt" IS NULL AND "rejectReason" IS NULL)
  OR ("status" = 'VERIFIED' AND "verifiedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "rejectReason" IS NULL)
  OR ("status" = 'REJECTED' AND "rejectedAt" IS NOT NULL AND length(btrim("rejectReason")) > 0)
);
-- The unique key is the normalised transaction ID, so the database refuses a duplicate even from two requests at once.
ALTER TABLE "Advance" ADD CONSTRAINT "Advance_txKey_normalised" CHECK ("txKey" = lower(btrim("transactionId")) AND length("txKey") > 0);
