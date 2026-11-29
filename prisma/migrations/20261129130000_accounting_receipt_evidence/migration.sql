CREATE TABLE "AccountingReceiptEvidence" (
  "id" UUID PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "digest" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "original" BYTEA NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "merchant" TEXT,
  "receiptDate" DATE,
  "amountCents" INTEGER,
  "targetKind" TEXT,
  "targetId" TEXT,
  "targetLabel" TEXT,
  "targetContext" TEXT,
  "targetAccount" TEXT,
  "targetDate" DATE,
  "attachedBy" TEXT,
  "attachedAt" TIMESTAMP(3),
  CONSTRAINT "AccountingReceiptEvidence_target_check" CHECK (
    ("targetKind" IS NULL AND "targetId" IS NULL AND "attachedAt" IS NULL AND "attachedBy" IS NULL)
    OR ("targetKind" IN ('bank', 'bill', 'payment') AND "targetId" IS NOT NULL
      AND "attachedAt" IS NOT NULL AND "attachedBy" IS NOT NULL AND "merchant" IS NOT NULL
      AND "receiptDate" IS NOT NULL AND "amountCents" > 0)
  )
);
CREATE UNIQUE INDEX "AccountingReceiptEvidence_org_digest_key" ON "AccountingReceiptEvidence" ("organizationId", "digest");
CREATE INDEX "AccountingReceiptEvidence_org_created_idx" ON "AccountingReceiptEvidence" ("organizationId", "createdAt");
CREATE INDEX "AccountingReceiptEvidence_org_target_idx" ON "AccountingReceiptEvidence" ("organizationId", "targetKind", "targetId");
