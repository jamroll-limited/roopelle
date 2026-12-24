-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('CASH', 'BANK', 'MFS', 'GATEWAY');

-- CreateEnum
CREATE TYPE "AccountDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "AccountCategory" AS ENUM ('ADVANCE', 'CASH_RECEIPT', 'PATHAO_PAYOUT', 'SUPPLIER_PAYMENT', 'EXPENSE', 'REFUND', 'TRANSFER_IN', 'TRANSFER_OUT', 'TRANSFER_FEE', 'OPENING_ADJUSTMENT', 'CASH_DIFFERENCE', 'ONLINE_PAYMENT', 'GATEWAY_FEE');

-- CreateTable
CREATE TABLE "FinancialAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "provider" TEXT,
    "accountNumber" TEXT,
    "openingBalance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "openingDate" DATE NOT NULL,
    "defaultForMethod" "MoneyMethod",
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "FinancialAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountTransaction" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "direction" "AccountDirection" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "category" "AccountCategory" NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "referenceNumber" TEXT,
    "note" TEXT,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "reversalOfId" TEXT,
    "createdById" TEXT,
    "seq" SERIAL NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountTransfer" (
    "id" TEXT NOT NULL,
    "fromAccountId" TEXT NOT NULL,
    "toAccountId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "fee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "reference" TEXT,
    "note" TEXT,
    "transferredAt" TIMESTAMPTZ(3) NOT NULL,
    "reversalOfId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyCashClosing" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "expectedBalance" DECIMAL(12,2) NOT NULL,
    "countedBalance" DECIMAL(12,2) NOT NULL,
    "difference" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "closedById" TEXT,
    "closedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopenedById" TEXT,
    "reopenedAt" TIMESTAMPTZ(3),
    "reopenReason" TEXT,

    CONSTRAINT "DailyCashClosing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinancialAccount_name_key" ON "FinancialAccount"("name");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialAccount_defaultForMethod_key" ON "FinancialAccount"("defaultForMethod");

-- CreateIndex
CREATE UNIQUE INDEX "AccountTransaction_reversalOfId_key" ON "AccountTransaction"("reversalOfId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountTransaction_seq_key" ON "AccountTransaction"("seq");

-- CreateIndex
CREATE INDEX "AccountTransaction_accountId_occurredAt_idx" ON "AccountTransaction"("accountId", "occurredAt");

-- CreateIndex
CREATE INDEX "AccountTransaction_occurredAt_idx" ON "AccountTransaction"("occurredAt");

-- CreateIndex
CREATE INDEX "AccountTransaction_referenceType_referenceId_idx" ON "AccountTransaction"("referenceType", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountTransfer_reversalOfId_key" ON "AccountTransfer"("reversalOfId");

-- CreateIndex
CREATE INDEX "AccountTransfer_transferredAt_idx" ON "AccountTransfer"("transferredAt");

-- CreateIndex
CREATE INDEX "DailyCashClosing_accountId_day_idx" ON "DailyCashClosing"("accountId", "day");

-- AddForeignKey
ALTER TABLE "AccountTransaction" ADD CONSTRAINT "AccountTransaction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountTransaction" ADD CONSTRAINT "AccountTransaction_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "AccountTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountTransaction" ADD CONSTRAINT "AccountTransaction_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountTransfer" ADD CONSTRAINT "AccountTransfer_fromAccountId_fkey" FOREIGN KEY ("fromAccountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountTransfer" ADD CONSTRAINT "AccountTransfer_toAccountId_fkey" FOREIGN KEY ("toAccountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountTransfer" ADD CONSTRAINT "AccountTransfer_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "AccountTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountTransfer" ADD CONSTRAINT "AccountTransfer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyCashClosing" ADD CONSTRAINT "DailyCashClosing_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "FinancialAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyCashClosing" ADD CONSTRAINT "DailyCashClosing_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyCashClosing" ADD CONSTRAINT "DailyCashClosing_reopenedById_fkey" FOREIGN KEY ("reopenedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Direction carries the sign, so an amount is always above zero. A fee can be zero.
ALTER TABLE "AccountTransaction" ADD CONSTRAINT "AccountTransaction_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "AccountTransfer" ADD CONSTRAINT "AccountTransfer_amounts" CHECK ("amount" > 0 AND "fee" >= 0 AND "fromAccountId" <> "toAccountId");
ALTER TABLE "DailyCashClosing" ADD CONSTRAINT "DailyCashClosing_difference" CHECK ("difference" = "countedBalance" - "expectedBalance");
-- One closing in force per wallet and day; reopened ones stay as history.
CREATE UNIQUE INDEX "DailyCashClosing_in_force_key" ON "DailyCashClosing"("accountId", "day") WHERE "reopenedAt" IS NULL;

-- Wallet permissions: Admin holds every key, Accounts runs the wallets, Managers read them.
INSERT INTO "Permission" (id, key) VALUES ('permission:account.view', 'account.view'), ('permission:account.manage', 'account.manage') ON CONFLICT (key) DO NOTHING;
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r.id, p.id FROM "Role" r JOIN "Permission" p ON (p.key = 'account.view' AND r.name IN ('ADMIN', 'ACCOUNTS', 'MANAGER')) OR (p.key = 'account.manage' AND r.name IN ('ADMIN', 'ACCOUNTS'))
ON CONFLICT DO NOTHING;
