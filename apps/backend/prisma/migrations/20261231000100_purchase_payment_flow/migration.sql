-- Damaged units no longer hold a Purchase: they are left out, and only the good units enter stock and are owed.
-- A Purchase on hold counts as checked, by whoever found the damage. Nothing of it is in stock or owed yet, so only its own total changes.
UPDATE "Purchase" p SET "status" = 'QA_PASSED', "qaVerifiedAt" = p."heldAt", "qaVerifiedById" = p."heldById",
  "total" = (SELECT coalesce(sum((l."quantity" - l."damagedQuantity") * l."unitCost"), 0) FROM "PurchaseLine" l WHERE l."purchaseId" = p.id)
WHERE p."status" = 'ON_HOLD';

-- AlterEnum: ON_HOLD is gone. The check compares with the old type, so it is made again.
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_approved_has_time";
CREATE TYPE "PurchaseStatus_new" AS ENUM ('INVOICED', 'RECEIVED', 'QA_PASSED', 'APPROVED', 'CANCELLED');
ALTER TABLE "Purchase" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Purchase" ALTER COLUMN "status" TYPE "PurchaseStatus_new" USING ("status"::text::"PurchaseStatus_new");
ALTER TYPE "PurchaseStatus" RENAME TO "PurchaseStatus_old";
ALTER TYPE "PurchaseStatus_new" RENAME TO "PurchaseStatus";
DROP TYPE "PurchaseStatus_old";
ALTER TABLE "Purchase" ALTER COLUMN "status" SET DEFAULT 'INVOICED';
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_approved_has_time" CHECK ("status" <> 'APPROVED' OR "approvedAt" IS NOT NULL);
