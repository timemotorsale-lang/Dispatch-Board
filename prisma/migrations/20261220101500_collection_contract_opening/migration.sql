-- Separate standalone shadow contract records: imported portfolio, balances, and automation are untouched.
CREATE TYPE "CollectionContractOpeningStatus" AS ENUM ('OPEN', 'ATTACHED', 'VOIDED');
CREATE TABLE "CollectionContractOpening" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "referenceKey" TEXT NOT NULL,
    "signedEvidence" TEXT NOT NULL,
    "accountType" "CollectionAccountType" NOT NULL,
    "contractDate" DATE NOT NULL,
    "identity" JSONB NOT NULL,
    "terms" JSONB NOT NULL,
    "schedule" JSONB NOT NULL,
    "schedulePolicy" JSONB NOT NULL,
    "confirmationHash" TEXT NOT NULL,
    "status" "CollectionContractOpeningStatus" NOT NULL DEFAULT 'OPEN',
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attachedAccountId" TEXT,
    "attachedAt" TIMESTAMP(3),
    "attachedByUserId" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedByUserId" TEXT,
    "voidReason" TEXT,
    CONSTRAINT "CollectionContractOpening_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CollectionContractOpening_attachedAccountId_key" ON "CollectionContractOpening"("attachedAccountId");
CREATE UNIQUE INDEX "CollectionContractOpening_organizationId_referenceKey_key" ON "CollectionContractOpening"("organizationId", "referenceKey");
CREATE INDEX "CollectionContractOpening_organizationId_status_createdAt_idx" ON "CollectionContractOpening"("organizationId", "status", "createdAt");
CREATE INDEX "CollectionContractOpening_organizationId_vehicleId_status_idx" ON "CollectionContractOpening"("organizationId", "vehicleId", "status");
CREATE INDEX "CollectionContractOpening_customerId_idx" ON "CollectionContractOpening"("customerId");
CREATE INDEX "CollectionContractOpening_vehicleId_idx" ON "CollectionContractOpening"("vehicleId");
ALTER TABLE "CollectionContractOpening" ADD CONSTRAINT "CollectionContractOpening_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CollectionContractOpening" ADD CONSTRAINT "CollectionContractOpening_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CollectionContractOpening" ADD CONSTRAINT "CollectionContractOpening_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CollectionContractOpening" ADD CONSTRAINT "CollectionContractOpening_attachedAccountId_fkey" FOREIGN KEY ("attachedAccountId") REFERENCES "CollectionAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
