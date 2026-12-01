-- CreateEnum
CREATE TYPE "MigrationImageStatus" AS ENUM ('PENDING', 'STORED', 'FAILED', 'CANCELLED');

-- AlterTable
ALTER TABLE "ImportError" ADD COLUMN     "category" TEXT NOT NULL DEFAULT 'PRODUCT',
ADD COLUMN     "imageUrl" TEXT,
ADD COLUMN     "level" TEXT NOT NULL DEFAULT 'ERROR',
ADD COLUMN     "productName" TEXT,
ADD COLUMN     "sourceId" TEXT;

-- AlterTable
ALTER TABLE "ImportJob" ADD COLUMN     "brandsCreated" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "categoriesCreated" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "imagesCancelled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "variationsCreated" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "variationsUpdated" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "zip" JSONB;

-- AlterTable
ALTER TABLE "OrderItem" ALTER COLUMN "sku" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ProductVariant" ALTER COLUMN "sku" DROP NOT NULL;

-- CreateTable
CREATE TABLE "ProductMigration" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'woocommerce',
    "sourceProductId" TEXT NOT NULL,
    "sourceVariationId" TEXT NOT NULL DEFAULT '',
    "sourceSku" TEXT,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "jobId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductMigration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MigrationImage" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantIds" TEXT[],
    "sourceUrl" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "status" "MigrationImageStatus" NOT NULL DEFAULT 'PENDING',
    "downloaded" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "productImageId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MigrationImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportedImage" (
    "sourceUrl" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportedImage_pkey" PRIMARY KEY ("sourceUrl")
);

-- CreateIndex
CREATE INDEX "ProductMigration_productId_idx" ON "ProductMigration"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductMigration_source_sourceProductId_sourceVariationId_key" ON "ProductMigration"("source", "sourceProductId", "sourceVariationId");

-- CreateIndex
CREATE INDEX "MigrationImage_jobId_status_idx" ON "MigrationImage"("jobId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationImage_jobId_productId_sourceUrl_key" ON "MigrationImage"("jobId", "productId", "sourceUrl");

-- CreateIndex
CREATE INDEX "ImportedImage_contentHash_idx" ON "ImportedImage"("contentHash");

-- AddForeignKey
ALTER TABLE "ProductMigration" ADD CONSTRAINT "ProductMigration_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MigrationImage" ADD CONSTRAINT "MigrationImage_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "ImportJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MigrationImage" ADD CONSTRAINT "MigrationImage_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

