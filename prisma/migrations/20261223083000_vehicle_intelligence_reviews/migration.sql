CREATE TABLE "VehicleIntelligenceReview" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "vehicleId" TEXT NOT NULL,
  "diagnosticCaseId" TEXT,
  "authorUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('RECALL_CHECK','WARRANTY_REFERRAL','CATALOG_LEAD')),
  "status" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "notes" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "snapshot" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("vehicleId", "organizationId") REFERENCES "Vehicle"("id", "organizationId") ON DELETE RESTRICT,
  FOREIGN KEY ("diagnosticCaseId", "organizationId") REFERENCES "DiagnosticCase"("id", "organizationId") ON DELETE RESTRICT
);
CREATE INDEX "VehicleIntelligenceReview_org_vehicle_created_idx" ON "VehicleIntelligenceReview"("organizationId", "vehicleId", "createdAt");
CREATE INDEX "VehicleIntelligenceReview_org_case_created_idx" ON "VehicleIntelligenceReview"("organizationId", "diagnosticCaseId", "createdAt");
