-- CreateTable
CREATE TABLE "MigrationException" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceRow" INTEGER NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "resolution" TEXT,
    "resolutionReason" TEXT,
    "resolvedByUserId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MigrationException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MigrationMappingVersion" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "profile" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "columnMap" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MigrationMappingVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MigrationImportJob" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "profileKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "reportDate" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "payload" JSONB,
    "summary" JSONB,
    "failureCode" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "MigrationImportJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MigrationException_organizationId_status_createdAt_idx" ON "MigrationException"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationException_organizationId_sourceType_sourceId_sourc_key" ON "MigrationException"("organizationId", "sourceType", "sourceId", "sourceRow", "kind");

-- CreateIndex
CREATE INDEX "MigrationMappingVersion_organizationId_profile_createdAt_idx" ON "MigrationMappingVersion"("organizationId", "profile", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationMappingVersion_organizationId_profile_version_key" ON "MigrationMappingVersion"("organizationId", "profile", "version");

-- CreateIndex
CREATE INDEX "MigrationImportJob_organizationId_status_createdAt_idx" ON "MigrationImportJob"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "MigrationImportJob_status_leaseUntil_createdAt_idx" ON "MigrationImportJob"("status", "leaseUntil", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationImportJob_organizationId_profileKey_fileHash_repor_key" ON "MigrationImportJob"("organizationId", "profileKey", "fileHash", "reportDate");

-- AddForeignKey
ALTER TABLE "MigrationException" ADD CONSTRAINT "MigrationException_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MigrationMappingVersion" ADD CONSTRAINT "MigrationMappingVersion_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MigrationImportJob" ADD CONSTRAINT "MigrationImportJob_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

