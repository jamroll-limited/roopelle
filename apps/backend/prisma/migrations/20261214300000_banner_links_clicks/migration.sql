-- CreateEnum
CREATE TYPE "BannerLinkType" AS ENUM ('PRODUCT', 'CATEGORY', 'BRAND', 'OFFER_PAGE', 'URL');

-- AlterEnum
ALTER TYPE "BannerPlacement" ADD VALUE 'POPUP';

-- AlterTable
ALTER TABLE "Banner" ADD COLUMN "clickCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "linkType" "BannerLinkType",
ADD COLUMN "linkValue" TEXT;

-- Every existing link is an address, so it becomes link type URL with the same value. Blank links stay unlinked.
UPDATE "Banner" SET "linkType" = 'URL', "linkValue" = btrim("linkUrl") WHERE "linkUrl" IS NOT NULL AND btrim("linkUrl") <> '';

-- AlterTable
ALTER TABLE "Banner" DROP COLUMN "linkUrl";
