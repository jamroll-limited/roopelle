-- A Customer's offer for a variant that is out of stock.
CREATE TABLE "PriceRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "offeredPrice" DECIMAL(12,2) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "note" TEXT,
    "status" "RequestStatus" NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "PriceRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PriceRequest_amounts" CHECK ("offeredPrice" > 0 AND "quantity" > 0)
);
CREATE INDEX "PriceRequest_status_createdAt_idx" ON "PriceRequest"("status", "createdAt");
CREATE INDEX "PriceRequest_variantId_idx" ON "PriceRequest"("variantId");
CREATE INDEX "PriceRequest_userId_idx" ON "PriceRequest"("userId");
-- One open offer per Customer and variant; a new offer replaces it.
CREATE UNIQUE INDEX "PriceRequest_open" ON "PriceRequest"("userId", "variantId") WHERE "status" IN ('NEW', 'IN_PROGRESS');
ALTER TABLE "PriceRequest" ADD CONSTRAINT "PriceRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PriceRequest" ADD CONSTRAINT "PriceRequest_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
