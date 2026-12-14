/*
  Phone-unique Customers, optional Customer email, Customer counts and tags.

  Data moves:
  - Every User.phone is normalised to 01XXXXXXXXX (same rule as normalizeBdPhone in packages/shared).
  - User.phoneKey (unique) is set to the normalised phone of each non-staff User whose valid Bangladeshi mobile number is
    held by no other non-staff User. Rows that share a phone keep phoneKey NULL, are NOT merged and are reported with a
    NOTICE here and by GET /admin/customers/duplicates until a person changes the phone on all but one of them.
  - Guest orders (userId NULL) whose phone has no Customer get one (passwordless, named from the latest shipping address);
    every guest order is then linked to the Customer with that phone, except where the phone is a leftover duplicate.
  - ordersCount, deliveredCount, returnedCount, rejectedCount, totalSpent and lastOrderAt are computed from those orders
    (returned = cancelled after SHIPPED, rejected = cancelled while PENDING, read from the status history) and tag is derived
    with the default thresholds (customers.* settings are unset, so the code defaults apply).
*/
-- CreateEnum
CREATE TYPE "CustomerTag" AS ENUM ('NEW', 'REGULAR', 'LOYAL', 'RISKY');

-- AlterTable
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL,
ADD COLUMN     "deliveredCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastOrderAt" TIMESTAMPTZ(3),
ADD COLUMN     "ordersCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "phoneKey" TEXT,
ADD COLUMN     "rejectedCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "returnedCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tag" "CustomerTag" NOT NULL DEFAULT 'NEW',
ADD COLUMN     "totalSpent" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "User_phoneKey_key" ON "User"("phoneKey");

-- CreateIndex
CREATE INDEX "User_tag_idx" ON "User"("tag");

-- AlterTable
ALTER TABLE "ProductReview" ALTER COLUMN "email" DROP NOT NULL;

-- Normalise phones.
UPDATE "User" SET "phone" = regexp_replace(regexp_replace("phone", '[^0-9+]', '', 'g'), '^\+?88', '') WHERE "phone" IS NOT NULL;

-- One Customer per valid phone; duplicates stay NULL for a person to resolve.
UPDATE "User" u SET "phoneKey" = u."phone"
WHERE u."isStaff" = false AND u."phone" ~ '^01[3-9][0-9]{8}$'
  AND (SELECT count(*) FROM "User" d WHERE d."isStaff" = false AND d."phone" = u."phone") = 1;

-- Customers for guest orders whose phone has no Customer yet.
INSERT INTO "User" ("id", "name", "phone", "phoneKey", "updatedAt")
SELECT 'cg' || md5(g.np), g.name, g.np, g.np, now()
FROM (
  SELECT DISTINCT ON (o.np) o.np, COALESCE(NULLIF(trim(a."fullName"), ''), 'Customer') AS name
  FROM (SELECT x."id", x."placedAt", regexp_replace(regexp_replace(x."phone", '[^0-9+]', '', 'g'), '^\+?88', '') AS np FROM "Order" x WHERE x."userId" IS NULL) o
  LEFT JOIN "OrderAddress" a ON a."orderId" = o."id" AND a."type" = 'SHIPPING'
  WHERE o.np ~ '^01[3-9][0-9]{8}$'
    AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."isStaff" = false AND u."phone" = o.np)
  ORDER BY o.np, o."placedAt" DESC
) g;

-- Link guest orders to the Customer with the same phone.
UPDATE "Order" o SET "userId" = u."id"
FROM "User" u
WHERE o."userId" IS NULL AND u."phoneKey" = regexp_replace(regexp_replace(o."phone", '[^0-9+]', '', 'g'), '^\+?88', '');

-- Counts from existing orders.
UPDATE "User" u SET
  "ordersCount" = a."orders", "deliveredCount" = a."delivered", "returnedCount" = a."returned", "rejectedCount" = a."rejected",
  "totalSpent" = a."spent", "lastOrderAt" = a."last"
FROM (
  SELECT o."userId",
    count(*)::int AS "orders",
    count(*) FILTER (WHERE d."delivered")::int AS "delivered",
    count(*) FILTER (WHERE d."returned")::int AS "returned",
    count(*) FILTER (WHERE d."rejected")::int AS "rejected",
    COALESCE(sum(o."grandTotal") FILTER (WHERE d."delivered"), 0) AS "spent",
    max(o."placedAt") AS "last"
  FROM "Order" o
  CROSS JOIN LATERAL (SELECT
    (o."status" = 'DELIVERED' OR EXISTS (SELECT 1 FROM "OrderStatusHistory" h WHERE h."orderId" = o."id" AND h."toStatus" = 'DELIVERED')) AS "delivered",
    EXISTS (SELECT 1 FROM "OrderStatusHistory" h WHERE h."orderId" = o."id" AND h."fromStatus" = 'SHIPPED' AND h."toStatus" = 'CANCELLED') AS "returned",
    EXISTS (SELECT 1 FROM "OrderStatusHistory" h WHERE h."orderId" = o."id" AND h."fromStatus" = 'PENDING' AND h."toStatus" = 'CANCELLED') AS "rejected"
  ) d
  WHERE o."userId" IS NOT NULL
  GROUP BY o."userId"
) a
WHERE u."id" = a."userId";

-- Tags with the default thresholds: Risky (success < 60% over at least 2 finished orders) beats Loyal (5+ delivered, success >= 80%), then Regular (2+ delivered), else New.
UPDATE "User" SET "tag" = CASE
  WHEN "deliveredCount" + "returnedCount" >= 2 AND "deliveredCount" * 100 < 60 * ("deliveredCount" + "returnedCount") THEN 'RISKY'::"CustomerTag"
  WHEN "deliveredCount" >= 5 AND "deliveredCount" * 100 >= 80 * ("deliveredCount" + "returnedCount") THEN 'LOYAL'::"CustomerTag"
  WHEN "deliveredCount" >= 2 THEN 'REGULAR'::"CustomerTag"
  ELSE 'NEW'::"CustomerTag" END
WHERE "isStaff" = false AND "ordersCount" > 0;

-- Report phones held by more than one Customer. They are left for a person to resolve.
DO $$
DECLARE r record; n int := 0;
BEGIN
  FOR r IN SELECT "phone", count(*) AS rows, string_agg("id", ', ' ORDER BY "createdAt", "id") AS ids
           FROM "User" WHERE "isStaff" = false AND "phoneKey" IS NULL AND "phone" ~ '^01[3-9][0-9]{8}$'
           GROUP BY "phone" HAVING count(*) > 1 ORDER BY "phone" LOOP
    n := n + 1;
    RAISE NOTICE 'duplicate customer phone % held by % rows: %', r."phone", r.rows, r.ids;
  END LOOP;
  RAISE NOTICE '% duplicate customer phone(s) left for a person to merge (see GET /admin/customers/duplicates)', n;
END $$;
