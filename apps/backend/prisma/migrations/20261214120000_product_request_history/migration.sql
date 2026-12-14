-- CreateTable
CREATE TABLE "ProductRequestStatusChange" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fromStatus" "RequestStatus",
    "toStatus" "RequestStatus" NOT NULL,
    "note" TEXT NOT NULL,
    "actorId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductRequestStatusChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductRequestStatusChange_requestId_createdAt_idx" ON "ProductRequestStatusChange"("requestId", "createdAt");

-- AddForeignKey
ALTER TABLE "ProductRequestStatusChange" ADD CONSTRAINT "ProductRequestStatusChange_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ProductRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductRequestStatusChange" ADD CONSTRAINT "ProductRequestStatusChange_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The single staff note per request becomes its first history row. Who wrote it was never recorded, so the Employee stays empty.
INSERT INTO "ProductRequestStatusChange" ("id", "requestId", "fromStatus", "toStatus", "note", "actorId", "createdAt")
SELECT gen_random_uuid()::text, "id", NULL, "status", btrim("staffNote"), NULL, "updatedAt"
FROM "ProductRequest" WHERE "staffNote" IS NOT NULL AND btrim("staffNote") <> '';

-- AlterTable
ALTER TABLE "ProductRequest" DROP COLUMN "staffNote";
