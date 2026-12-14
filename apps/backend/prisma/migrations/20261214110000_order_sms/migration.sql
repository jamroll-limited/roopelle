-- Order SMS (ticket 11): an SMS log row can belong to an order. The five templates are `sms.template.*` settings; until one is saved the shared default text is used.

-- AlterTable
ALTER TABLE "SmsLog" ADD COLUMN     "orderId" TEXT;

-- CreateIndex
CREATE INDEX "SmsLog_orderId_idx" ON "SmsLog"("orderId");

-- AddForeignKey
ALTER TABLE "SmsLog" ADD CONSTRAINT "SmsLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
