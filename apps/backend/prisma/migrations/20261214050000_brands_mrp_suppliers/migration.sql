-- AlterTable
ALTER TABLE "Brand" ADD COLUMN     "country" TEXT;

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "mrp" DECIMAL(12,2);

-- CreateTable
CREATE TABLE "Supplier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ownerName" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "openingBalance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Supplier_name_key" ON "Supplier"("name");

-- CreateIndex
CREATE INDEX "Supplier_isActive_name_idx" ON "Supplier"("isActive", "name");

-- Data: the system Supplier that carries go-live stock (isSystem: cannot be edited or deleted)
INSERT INTO "Supplier" ("id", "name", "isSystem", "updatedAt")
VALUES ('supplier_opening_stock', 'Opening stock', true, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;
