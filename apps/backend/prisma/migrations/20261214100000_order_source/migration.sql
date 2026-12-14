-- CreateEnum
CREATE TYPE "OrderSource" AS ENUM ('WEBSITE', 'PHONE', 'FACEBOOK');

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "source" "OrderSource" NOT NULL DEFAULT 'WEBSITE';
