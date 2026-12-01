ALTER TABLE "ProductMigration" ADD COLUMN "lastJobId" TEXT;
UPDATE "ProductMigration" SET "lastJobId" = "jobId";
