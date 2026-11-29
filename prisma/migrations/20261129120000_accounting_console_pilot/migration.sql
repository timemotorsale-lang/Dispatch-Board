CREATE TABLE "AccountingConsolePilot" (
    "organizationId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "state" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AccountingConsolePilot_pkey" PRIMARY KEY ("organizationId"),
    CONSTRAINT "AccountingConsolePilot_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "Duty" ("id", "name", "workflowArea", "description", "createdAt", "updatedAt") VALUES
('duty-accounting-bookkeeping', 'Accounting bookkeeping', 'Accounting', 'Import, reconcile and prepare allocation proposals for the assigned organization.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('duty-accounting-review', 'Accounting review', 'Accounting', 'Review another staff member’s allocations and approve a pilot close for the assigned organization.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;
