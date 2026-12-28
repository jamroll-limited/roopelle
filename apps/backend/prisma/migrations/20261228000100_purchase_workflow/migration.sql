-- A Purchase now goes invoice, received, quality check, approval; stock, cost prices and the Supplier's balance change only on approval.
-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('INVOICED', 'RECEIVED', 'ON_HOLD', 'QA_PASSED', 'APPROVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PurchaseLineQaStatus" AS ENUM ('PENDING', 'PASSED', 'DAMAGED');

-- CreateEnum
CREATE TYPE "PurchaseActivityKind" AS ENUM ('INVOICED', 'RECEIVED', 'QA_FAILED', 'REPLACED', 'QA_PASSED', 'APPROVED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN     "approvedAt" TIMESTAMPTZ(3),
ADD COLUMN     "approvedById" TEXT,
ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMPTZ(3),
ADD COLUMN     "cancelledById" TEXT,
ADD COLUMN     "heldAt" TIMESTAMPTZ(3),
ADD COLUMN     "heldById" TEXT,
ADD COLUMN     "holdReason" TEXT,
ADD COLUMN     "qaVerifiedAt" TIMESTAMPTZ(3),
ADD COLUMN     "qaVerifiedById" TEXT,
ADD COLUMN     "receivedAt" TIMESTAMPTZ(3),
ADD COLUMN     "receivedById" TEXT,
ADD COLUMN     "status" "PurchaseStatus" NOT NULL DEFAULT 'INVOICED';

-- AlterTable
ALTER TABLE "PurchaseLine" ADD COLUMN     "damagedQuantity" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "qaNote" TEXT,
ADD COLUMN     "qaStatus" "PurchaseLineQaStatus" NOT NULL DEFAULT 'PENDING',
ALTER COLUMN "batchId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "PurchaseActivity" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "kind" "PurchaseActivityKind" NOT NULL,
    "note" TEXT,
    "meta" JSONB,
    "actorId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseActivity_seq_key" ON "PurchaseActivity"("seq");

-- CreateIndex
CREATE INDEX "PurchaseActivity_purchaseId_seq_idx" ON "PurchaseActivity"("purchaseId", "seq");

-- CreateIndex
CREATE INDEX "Purchase_status_purchasedAt_idx" ON "Purchase"("status", "purchasedAt");

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_qaVerifiedById_fkey" FOREIGN KEY ("qaVerifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_heldById_fkey" FOREIGN KEY ("heldById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseActivity" ADD CONSTRAINT "PurchaseActivity_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "Purchase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseActivity" ADD CONSTRAINT "PurchaseActivity_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_approved_has_time" CHECK ("status" <> 'APPROVED' OR "approvedAt" IS NOT NULL);
ALTER TABLE "PurchaseLine" ADD CONSTRAINT "PurchaseLine_damaged_range" CHECK ("damagedQuantity" BETWEEN 0 AND "quantity");

-- Every Purchase saved before this already put its stock in and is owed to its Supplier, so it is approved as of the moment it was saved.
-- Nobody approved it in the app, so the "by" columns and the activity stay empty rather than name someone.
UPDATE "Purchase" SET "status" = 'APPROVED', "receivedAt" = "createdAt", "qaVerifiedAt" = "createdAt", "approvedAt" = "createdAt";
UPDATE "PurchaseLine" SET "qaStatus" = 'PASSED';

-- Admin holds every key; no other Role gets this one until an Admin ticks it.
INSERT INTO "Permission" (id, key) VALUES ('permission:purchase.approve', 'purchase.approve') ON CONFLICT (key) DO NOTHING;
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "Role" r JOIN "Permission" p ON p.key = 'purchase.approve' WHERE r.name = 'ADMIN'
ON CONFLICT DO NOTHING;
