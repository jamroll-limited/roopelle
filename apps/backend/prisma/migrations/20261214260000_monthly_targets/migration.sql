-- CreateTable
CREATE TABLE "Target" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "salesValue" DECIMAL(12,2) NOT NULL,
    "orderCount" INTEGER,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Target_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TargetSplit" (
    "id" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "salesValue" DECIMAL(12,2) NOT NULL,
    "orderCount" INTEGER,

    CONSTRAINT "TargetSplit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Target_month_key" ON "Target"("month");

-- CreateIndex
CREATE INDEX "TargetSplit_employeeId_idx" ON "TargetSplit"("employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "TargetSplit_targetId_employeeId_key" ON "TargetSplit"("targetId", "employeeId");

-- AddForeignKey
ALTER TABLE "Target" ADD CONSTRAINT "Target_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Target" ADD CONSTRAINT "Target_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TargetSplit" ADD CONSTRAINT "TargetSplit_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "Target"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TargetSplit" ADD CONSTRAINT "TargetSplit_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A Target is a goal above zero, in a real calendar month, and an order count is a whole number above zero when there is one.
ALTER TABLE "Target" ADD CONSTRAINT "Target_month_format" CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "Target" ADD CONSTRAINT "Target_salesValue_positive" CHECK ("salesValue" > 0);
ALTER TABLE "Target" ADD CONSTRAINT "Target_orderCount_positive" CHECK ("orderCount" IS NULL OR "orderCount" > 0);
ALTER TABLE "TargetSplit" ADD CONSTRAINT "TargetSplit_salesValue_positive" CHECK ("salesValue" > 0);
ALTER TABLE "TargetSplit" ADD CONSTRAINT "TargetSplit_orderCount_positive" CHECK ("orderCount" IS NULL OR "orderCount" > 0);
