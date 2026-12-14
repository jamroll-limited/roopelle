-- AlterTable
ALTER TABLE "Return" ADD COLUMN     "reason" TEXT;

-- The reasons a Return can give at intake, edited in App settings. Databases that already exist get the defaults here; the seed adds them to new ones.
INSERT INTO "Setting" ("key", "value", "updatedAt")
VALUES ('returns.reasons', '["Customer refused at the door","Customer not reachable","Wrong or damaged product","Ordered by mistake","Delivery took too long","Other"]'::jsonb, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
