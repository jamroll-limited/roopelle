-- CreateEnum
CREATE TYPE "IncompleteOrderStatus" AS ENUM ('NEW', 'CONTACTED', 'CONVERTED', 'DISMISSED');

-- CreateTable
CREATE TABLE "IncompleteOrder" (
    "id" TEXT NOT NULL,
    "cartId" TEXT,
    "userId" TEXT,
    "phone" TEXT NOT NULL,
    "fullName" TEXT,
    "email" TEXT,
    "line1" TEXT,
    "area" TEXT,
    "district" TEXT,
    "policeStationId" TEXT,
    "customerNote" TEXT,
    "paymentMethod" TEXT,
    "packagingOptionId" TEXT,
    "couponCode" TEXT,
    "items" JSONB NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "discountTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "grandTotal" DECIMAL(12,2) NOT NULL,
    "status" "IncompleteOrderStatus" NOT NULL DEFAULT 'NEW',
    "callerId" TEXT,
    "convertedOrderId" TEXT,
    "convertedById" TEXT,
    "convertedAt" TIMESTAMPTZ(3),
    "dismissReason" TEXT,
    "dismissedById" TEXT,
    "dismissedAt" TIMESTAMPTZ(3),
    "ip" TEXT,
    "lastActivityAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IncompleteOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncompleteOrderCall" (
    "id" TEXT NOT NULL,
    "incompleteOrderId" TEXT NOT NULL,
    "callerId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "screenshotKey" TEXT,
    "calledAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncompleteOrderCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IncompleteOrder_convertedOrderId_key" ON "IncompleteOrder"("convertedOrderId");

-- CreateIndex
CREATE INDEX "IncompleteOrder_status_lastActivityAt_idx" ON "IncompleteOrder"("status", "lastActivityAt");

-- CreateIndex
CREATE INDEX "IncompleteOrder_phone_status_idx" ON "IncompleteOrder"("phone", "status");

-- CreateIndex
CREATE INDEX "IncompleteOrder_cartId_status_idx" ON "IncompleteOrder"("cartId", "status");

-- CreateIndex
CREATE INDEX "IncompleteOrder_callerId_status_idx" ON "IncompleteOrder"("callerId", "status");

-- CreateIndex
CREATE INDEX "IncompleteOrderCall_incompleteOrderId_calledAt_idx" ON "IncompleteOrderCall"("incompleteOrderId", "calledAt");

-- CreateIndex
CREATE INDEX "IncompleteOrderCall_callerId_calledAt_idx" ON "IncompleteOrderCall"("callerId", "calledAt");

-- AddForeignKey
ALTER TABLE "IncompleteOrder" ADD CONSTRAINT "IncompleteOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncompleteOrder" ADD CONSTRAINT "IncompleteOrder_policeStationId_fkey" FOREIGN KEY ("policeStationId") REFERENCES "PoliceStation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncompleteOrder" ADD CONSTRAINT "IncompleteOrder_callerId_fkey" FOREIGN KEY ("callerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncompleteOrder" ADD CONSTRAINT "IncompleteOrder_convertedOrderId_fkey" FOREIGN KEY ("convertedOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncompleteOrder" ADD CONSTRAINT "IncompleteOrder_convertedById_fkey" FOREIGN KEY ("convertedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncompleteOrder" ADD CONSTRAINT "IncompleteOrder_dismissedById_fkey" FOREIGN KEY ("dismissedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncompleteOrderCall" ADD CONSTRAINT "IncompleteOrderCall_incompleteOrderId_fkey" FOREIGN KEY ("incompleteOrderId") REFERENCES "IncompleteOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncompleteOrderCall" ADD CONSTRAINT "IncompleteOrderCall_callerId_fkey" FOREIGN KEY ("callerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One open record per storefront cart, so repeated edits always update the same one. Prisma cannot express a partial unique index, so it is raw SQL.
CREATE UNIQUE INDEX "IncompleteOrder_one_open_per_cart" ON "IncompleteOrder"("cartId") WHERE "status" IN ('NEW', 'CONTACTED');
