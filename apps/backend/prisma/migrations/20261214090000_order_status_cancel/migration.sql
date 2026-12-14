-- The order lifecycle (docs/admin-upgrade/02-spec.md "Order lifecycle"): Pending, Rejected, Confirmed, Packed, Handed over,
-- Delivered, Partial delivery, Returned, Cancelled. Existing rows are mapped old -> new in this one migration and the old
-- values are dropped. Order totals, payment status and Customer counters are not touched.
--
--   PENDING          -> PENDING
--   AWAITING_PAYMENT -> PENDING   (an unpaid online order; the payment state, not the status, keeps it out of the Pending queue)
--   PROCESSING       -> CONFIRMED
--   CONFIRMED, PACKED, DELIVERED -> unchanged
--   SHIPPED          -> HANDED_OVER
--   FAILED           -> CANCELLED (its payment status stays FAILED)
--   REFUNDED         -> the status it had before the refund (from the history row that refunded it), else CANCELLED (its payment status stays REFUNDED)
--   CANCELLED        -> RETURNED when it was cancelled after SHIPPED; REJECTED when it was cancelled from Pending (a Reject, or the
--                       customer cancelling before Confirm: both were already counted as Rejected on the Customer) or carries a
--                       reject reason; otherwise CANCELLED
--
-- The same mapping applies to the status columns of OrderStatusHistory and to the status rows of the Order log. Rows are kept,
-- so a refund or a payment confirmation stays on the timeline (its from and to may now be equal).

-- The columns are plain text while the data moves, because the new values do not exist in the old type.
ALTER TABLE "Order" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Order" ALTER COLUMN "status" TYPE TEXT USING "status"::text;
ALTER TABLE "OrderStatusHistory" ALTER COLUMN "fromStatus" TYPE TEXT USING "fromStatus"::text;
ALTER TABLE "OrderStatusHistory" ALTER COLUMN "toStatus" TYPE TEXT USING "toStatus"::text;

-- 1. A refunded order goes back to the status it had before the refund (still in old values; step 4 maps it).
UPDATE "Order" o SET "status" = coalesce((
  SELECT h."fromStatus" FROM "OrderStatusHistory" h
  WHERE h."orderId" = o."id" AND h."toStatus" = 'REFUNDED' AND h."fromStatus" IS NOT NULL AND h."fromStatus" <> 'REFUNDED'
  ORDER BY h."createdAt" DESC, h."id" DESC LIMIT 1
), 'CANCELLED') WHERE o."status" = 'REFUNDED';
UPDATE "OrderStatusHistory" SET "toStatus" = coalesce("fromStatus", 'CANCELLED') WHERE "toStatus" = 'REFUNDED';
UPDATE "OrderStatusHistory" SET "fromStatus" = 'CANCELLED' WHERE "fromStatus" = 'REFUNDED';
UPDATE "OrderLog" SET "toValue" = coalesce("fromValue", 'CANCELLED') WHERE "field" = 'status' AND "toValue" = 'REFUNDED';
UPDATE "OrderLog" SET "fromValue" = 'CANCELLED' WHERE "field" = 'status' AND "fromValue" = 'REFUNDED';

-- 2. A cancel after SHIPPED was a return (migration 20261214040000 already counts it as one), and Cancelled is no longer possible once Handed over.
UPDATE "Order" o SET "status" = 'RETURNED'
WHERE o."status" = 'CANCELLED' AND EXISTS (SELECT 1 FROM "OrderStatusHistory" h WHERE h."orderId" = o."id" AND h."fromStatus" = 'SHIPPED' AND h."toStatus" = 'CANCELLED');
UPDATE "OrderStatusHistory" SET "toStatus" = 'RETURNED' WHERE "fromStatus" = 'SHIPPED' AND "toStatus" = 'CANCELLED';
UPDATE "OrderLog" SET "toValue" = 'RETURNED' WHERE "field" = 'status' AND "fromValue" = 'SHIPPED' AND "toValue" = 'CANCELLED';

-- A cancel from Pending was a Reject.
UPDATE "Order" o SET "status" = 'REJECTED'
WHERE o."status" = 'CANCELLED' AND (o."rejectReason" IS NOT NULL OR EXISTS (SELECT 1 FROM "OrderStatusHistory" h WHERE h."orderId" = o."id" AND h."fromStatus" = 'PENDING' AND h."toStatus" = 'CANCELLED'));
UPDATE "OrderStatusHistory" SET "toStatus" = 'REJECTED' WHERE "fromStatus" = 'PENDING' AND "toStatus" = 'CANCELLED';
UPDATE "OrderLog" SET "toValue" = 'REJECTED' WHERE "field" = 'status' AND "fromValue" = 'PENDING' AND "toValue" = 'CANCELLED';

-- 3. Renamed statuses, everywhere a status is stored.
UPDATE "Order" SET "status" = CASE "status" WHEN 'AWAITING_PAYMENT' THEN 'PENDING' WHEN 'PROCESSING' THEN 'CONFIRMED' WHEN 'SHIPPED' THEN 'HANDED_OVER' WHEN 'FAILED' THEN 'CANCELLED' ELSE "status" END;
UPDATE "OrderStatusHistory" SET
  "fromStatus" = CASE "fromStatus" WHEN 'AWAITING_PAYMENT' THEN 'PENDING' WHEN 'PROCESSING' THEN 'CONFIRMED' WHEN 'SHIPPED' THEN 'HANDED_OVER' WHEN 'FAILED' THEN 'CANCELLED' ELSE "fromStatus" END,
  "toStatus" = CASE "toStatus" WHEN 'AWAITING_PAYMENT' THEN 'PENDING' WHEN 'PROCESSING' THEN 'CONFIRMED' WHEN 'SHIPPED' THEN 'HANDED_OVER' WHEN 'FAILED' THEN 'CANCELLED' ELSE "toStatus" END;
UPDATE "OrderLog" SET
  "fromValue" = CASE "fromValue" WHEN 'AWAITING_PAYMENT' THEN 'PENDING' WHEN 'PROCESSING' THEN 'CONFIRMED' WHEN 'SHIPPED' THEN 'HANDED_OVER' WHEN 'FAILED' THEN 'CANCELLED' ELSE "fromValue" END,
  "toValue" = CASE "toValue" WHEN 'AWAITING_PAYMENT' THEN 'PENDING' WHEN 'PROCESSING' THEN 'CONFIRMED' WHEN 'SHIPPED' THEN 'HANDED_OVER' WHEN 'FAILED' THEN 'CANCELLED' ELSE "toValue" END
WHERE "field" = 'status';

-- 4. Swap the enum: the old values are gone.
DROP TYPE "OrderStatus";
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'REJECTED', 'CONFIRMED', 'PACKED', 'HANDED_OVER', 'DELIVERED', 'PARTIAL_DELIVERY', 'RETURNED', 'CANCELLED');
ALTER TABLE "Order" ALTER COLUMN "status" TYPE "OrderStatus" USING "status"::"OrderStatus";
ALTER TABLE "Order" ALTER COLUMN "status" SET DEFAULT 'PENDING';
ALTER TABLE "OrderStatusHistory" ALTER COLUMN "fromStatus" TYPE "OrderStatus" USING "fromStatus"::"OrderStatus";
ALTER TABLE "OrderStatusHistory" ALTER COLUMN "toStatus" TYPE "OrderStatus" USING "toStatus"::"OrderStatus";

-- The reasons a Cancel can give, edited in App settings. Databases that already exist get the defaults here; the seed adds them to new ones.
INSERT INTO "Setting" ("key", "value", "updatedAt")
VALUES ('order.cancelReasons', '["Customer asked to cancel","Customer unreachable","Out of stock","Item damaged or expired","Delivery not possible to this address","Duplicate order"]'::jsonb, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
