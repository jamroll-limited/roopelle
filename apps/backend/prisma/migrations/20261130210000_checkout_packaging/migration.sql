ALTER TABLE "Cart" ADD COLUMN "packagingOptionId" TEXT;
ALTER TABLE "Order" ALTER COLUMN "email" DROP NOT NULL, ADD COLUMN "packagingName" TEXT, ADD COLUMN "packagingTotal" DECIMAL(12,2) NOT NULL DEFAULT 0, ADD COLUMN "termsAcceptedAt" TIMESTAMPTZ(3);
ALTER TABLE "CouponUsage" ALTER COLUMN "email" DROP NOT NULL, ADD COLUMN "phone" TEXT;
CREATE INDEX "CouponUsage_couponId_phone_idx" ON "CouponUsage"("couponId", "phone");
ALTER TABLE "NewsletterSubscription" ADD COLUMN "name" TEXT;
CREATE TABLE "PackagingOption" (
    "id" TEXT NOT NULL, "name" TEXT NOT NULL, "imageUrl" TEXT, "price" DECIMAL(12,2) NOT NULL DEFAULT 0, "freeOverAmount" DECIMAL(12,2), "features" TEXT[], "isActive" BOOLEAN NOT NULL DEFAULT true, "sortOrder" INTEGER NOT NULL DEFAULT 0, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "PackagingOption_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PackagingOption_price_check" CHECK ("price" >= 0)
);
CREATE UNIQUE INDEX "PackagingOption_name_key" ON "PackagingOption"("name");
-- Past coupon uses are counted by phone too.
UPDATE "CouponUsage" u SET "phone" = o."phone" FROM "Order" o WHERE o.id = u."orderId";
