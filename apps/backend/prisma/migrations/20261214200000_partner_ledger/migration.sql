-- CreateEnum
CREATE TYPE "PartnerLedgerKind" AS ENUM ('CASH_COLLECTED', 'DELIVERY_CHARGE', 'MISSING_GOODS', 'PAYMENT', 'REVERSAL');

-- CreateTable
CREATE TABLE "PartnerLedgerEntry" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "kind" "PartnerLedgerKind" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "orderId" TEXT,
    "paymentId" TEXT,
    "missingGoodsId" TEXT,
    "note" TEXT,
    "createdById" TEXT,
    "seq" SERIAL NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerPayment" (
    "id" TEXT NOT NULL,
    "number" INTEGER,
    "partnerId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "reversalOfId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerPaymentAllocation" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerPaymentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLedgerEntry_missingGoodsId_key" ON "PartnerLedgerEntry"("missingGoodsId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerLedgerEntry_seq_key" ON "PartnerLedgerEntry"("seq");

-- CreateIndex
CREATE INDEX "PartnerLedgerEntry_partnerId_createdAt_idx" ON "PartnerLedgerEntry"("partnerId", "createdAt");

-- CreateIndex
CREATE INDEX "PartnerLedgerEntry_orderId_idx" ON "PartnerLedgerEntry"("orderId");

-- CreateIndex
CREATE INDEX "PartnerLedgerEntry_paymentId_idx" ON "PartnerLedgerEntry"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPayment_number_key" ON "PartnerPayment"("number");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerPayment_reversalOfId_key" ON "PartnerPayment"("reversalOfId");

-- CreateIndex
CREATE INDEX "PartnerPayment_partnerId_createdAt_idx" ON "PartnerPayment"("partnerId", "createdAt");

-- CreateIndex
CREATE INDEX "PartnerPaymentAllocation_paymentId_idx" ON "PartnerPaymentAllocation"("paymentId");

-- CreateIndex
CREATE INDEX "PartnerPaymentAllocation_orderId_idx" ON "PartnerPaymentAllocation"("orderId");

-- AddForeignKey
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "DeliveryPartner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PartnerPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_missingGoodsId_fkey" FOREIGN KEY ("missingGoodsId") REFERENCES "MissingGoods"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerPayment" ADD CONSTRAINT "PartnerPayment_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "DeliveryPartner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerPayment" ADD CONSTRAINT "PartnerPayment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerPayment" ADD CONSTRAINT "PartnerPayment_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "PartnerPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerPaymentAllocation" ADD CONSTRAINT "PartnerPaymentAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "PartnerPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerPaymentAllocation" ADD CONSTRAINT "PartnerPaymentAllocation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A ledger entry or payment of zero says nothing; signs carry the meaning (see partner-ledger.prisma).
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_amount_nonzero" CHECK ("amount" <> 0);
ALTER TABLE "PartnerPayment" ADD CONSTRAINT "PartnerPayment_amount_nonzero" CHECK ("amount" <> 0);
-- A reversal row has no voucher number; a receipt always has one.
ALTER TABLE "PartnerPayment" ADD CONSTRAINT "PartnerPayment_number_matches_kind" CHECK (("reversalOfId" IS NULL) = ("number" IS NOT NULL));
