-- AlterEnum
ALTER TYPE "StockMovementKind" ADD VALUE 'LOST';

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "cashCollected" DECIMAL(12,2),
ADD COLUMN     "outcomeAt" TIMESTAMPTZ(3),
ADD COLUMN     "outcomeTotal" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "keptQuantity" INTEGER;

-- CreateTable
CREATE TABLE "MissingGoods" (
    "id" TEXT NOT NULL,
    "deliveryPartnerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MissingGoods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MissingGoods_quantity_positive" CHECK ("quantity" > 0)
);

-- CreateIndex
CREATE INDEX "MissingGoods_deliveryPartnerId_createdAt_idx" ON "MissingGoods"("deliveryPartnerId", "createdAt");

-- CreateIndex
CREATE INDEX "MissingGoods_orderId_idx" ON "MissingGoods"("orderId");

-- CreateIndex
CREATE INDEX "MissingGoods_orderItemId_idx" ON "MissingGoods"("orderItemId");

-- AddForeignKey
ALTER TABLE "MissingGoods" ADD CONSTRAINT "MissingGoods_deliveryPartnerId_fkey" FOREIGN KEY ("deliveryPartnerId") REFERENCES "DeliveryPartner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MissingGoods" ADD CONSTRAINT "MissingGoods_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MissingGoods" ADD CONSTRAINT "MissingGoods_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MissingGoods" ADD CONSTRAINT "MissingGoods_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The Manager-only permission to change a delivery outcome after it was set (ADMIN holds every key; MANAGER gets it by default).
INSERT INTO "Permission" (id, key) VALUES ('permission:order.outcome.change', 'order.outcome.change') ON CONFLICT (key) DO NOTHING;
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "Role" r JOIN "Permission" p ON p.key = 'order.outcome.change' WHERE r.name IN ('ADMIN', 'MANAGER')
ON CONFLICT DO NOTHING;
