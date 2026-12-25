CREATE TABLE "RepairActualCostReview" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "repairOrderId" TEXT NOT NULL,
  "version" INTEGER NOT NULL CHECK ("version" > 0),
  "basisFingerprint" TEXT NOT NULL,
  "basis" JSONB NOT NULL,
  "costs" JSONB NOT NULL,
  "totalCents" INTEGER NOT NULL CHECK ("totalCents" >= 0),
  "requestId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "authorUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("repairOrderId", "organizationId") REFERENCES "RepairOrder"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "RepairActualCostReview_repairOrderId_version_key" ON "RepairActualCostReview"("repairOrderId", "version");
CREATE UNIQUE INDEX "RepairActualCostReview_organizationId_requestId_key" ON "RepairActualCostReview"("organizationId", "requestId");
CREATE INDEX "RepairActualCostReview_org_order_created_idx" ON "RepairActualCostReview"("organizationId", "repairOrderId", "createdAt");
