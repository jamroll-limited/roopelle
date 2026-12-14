-- CreateEnum
CREATE TYPE "DropBatchStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "DropBatch" (
    "id" TEXT NOT NULL,
    "days" INTEGER NOT NULL,
    "filter" JSONB NOT NULL,
    "status" "DropBatchStatus" NOT NULL DEFAULT 'OPEN',
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMPTZ(3),
    "closedById" TEXT,

    CONSTRAINT "DropBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DropContact" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "callerId" TEXT NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT true,
    "customerName" TEXT NOT NULL,
    "phone" TEXT,
    "tag" "CustomerTag" NOT NULL,
    "ordersCount" INTEGER NOT NULL,
    "totalSpent" DECIMAL(12,2) NOT NULL,
    "lastOrderAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DropContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DropCall" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "callerId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "screenshotKey" TEXT,
    "calledAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DropCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DropBatch_status_createdAt_idx" ON "DropBatch"("status", "createdAt");

-- CreateIndex
CREATE INDEX "DropContact_batchId_callerId_idx" ON "DropContact"("batchId", "callerId");

-- CreateIndex
CREATE INDEX "DropContact_callerId_open_idx" ON "DropContact"("callerId", "open");

-- CreateIndex
CREATE INDEX "DropContact_customerId_idx" ON "DropContact"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "DropContact_batchId_customerId_key" ON "DropContact"("batchId", "customerId");

-- CreateIndex
CREATE INDEX "DropCall_contactId_calledAt_idx" ON "DropCall"("contactId", "calledAt");

-- CreateIndex
CREATE INDEX "DropCall_callerId_calledAt_idx" ON "DropCall"("callerId", "calledAt");

-- AddForeignKey
ALTER TABLE "DropBatch" ADD CONSTRAINT "DropBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropBatch" ADD CONSTRAINT "DropBatch_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropContact" ADD CONSTRAINT "DropContact_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "DropBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropContact" ADD CONSTRAINT "DropContact_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropContact" ADD CONSTRAINT "DropContact_callerId_fkey" FOREIGN KEY ("callerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropCall" ADD CONSTRAINT "DropCall_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "DropContact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DropCall" ADD CONSTRAINT "DropCall_callerId_fkey" FOREIGN KEY ("callerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A Customer is in at most one open batch. Prisma cannot express a partial unique index, so it is raw SQL; DropContact.open mirrors the batch being open and closing a batch clears it for all its contacts.
CREATE UNIQUE INDEX "DropContact_one_open" ON "DropContact"("customerId") WHERE "open";

-- The call outcomes a caller can pick, edited in App settings. Databases that already exist get the defaults here; the seed adds them to new ones.
INSERT INTO "Setting" ("key", "value", "updatedAt")
VALUES ('drop.callOutcomes', '["Will order","Not interested","No answer","Phone off","Wrong number","Call back later"]'::jsonb, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
