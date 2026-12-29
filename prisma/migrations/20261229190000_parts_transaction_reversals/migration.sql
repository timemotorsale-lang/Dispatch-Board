-- Preserve original receipt, custody and recovery records; append linked reversal evidence.
ALTER TYPE "PartCustodyType" ADD VALUE 'REVERSAL';
ALTER TYPE "PartRecoveryStatus" ADD VALUE 'CANCELLED';
ALTER TABLE "PartReceipt" ADD COLUMN "reversedAt" TIMESTAMP(3), ADD COLUMN "reversalCorrelationId" TEXT;
ALTER TABLE "PartCustodyEvent" ADD COLUMN "reversalOfEventId" TEXT;
CREATE UNIQUE INDEX "PartCustodyEvent_reversalOfEventId_key" ON "PartCustodyEvent"("reversalOfEventId");
ALTER TABLE "PartCustodyEvent" ADD CONSTRAINT "PartCustodyEvent_reversalOfEventId_fkey" FOREIGN KEY ("reversalOfEventId") REFERENCES "PartCustodyEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
