-- CreateEnum
CREATE TYPE "TmsReconTrackCode" AS ENUM ('UNCLASSIFIED', 'RAPID', 'FULL');

-- CreateEnum
CREATE TYPE "TmsReconMilestoneKind" AS ENUM ('COSMETIC', 'DETAIL');

-- CreateEnum
CREATE TYPE "TmsReconMilestoneStatus" AS ENUM ('REQUIRED', 'NOT_REQUIRED', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'REOPENED', 'WAIVED', 'SKIPPED_CLASSIC');

-- CreateEnum
CREATE TYPE "TmsReconEventSource" AS ENUM ('RECON_BOARD', 'CLASSIC', 'SYSTEM');

-- CreateTable
CREATE TABLE "TmsReconTrack" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "repairOrderId" TEXT NOT NULL,
    "track" "TmsReconTrackCode" NOT NULL DEFAULT 'UNCLASSIFIED',
    "assessment" JSONB NOT NULL,
    "evidenceFingerprint" TEXT NOT NULL,
    "scopeVersion" INTEGER,
    "reason" TEXT NOT NULL,
    "source" "TmsReconEventSource" NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "assessedByUserId" TEXT NOT NULL,
    "assessedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TmsReconTrack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TmsReconMilestone" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "repairOrderId" TEXT NOT NULL,
    "lifecycleId" TEXT NOT NULL,
    "kind" "TmsReconMilestoneKind" NOT NULL,
    "status" "TmsReconMilestoneStatus" NOT NULL,
    "scopeVersion" INTEGER NOT NULL,
    "ownerUserId" TEXT,
    "scopeSummary" TEXT NOT NULL,
    "evidenceReferences" JSONB NOT NULL,
    "vendorWorkId" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "source" "TmsReconEventSource" NOT NULL,
    "changedByUserId" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TmsReconMilestone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TmsReconSettings" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TmsReconSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TmsReconTrack_repairOrderId_key" ON "TmsReconTrack"("repairOrderId");

-- CreateIndex
CREATE INDEX "TmsReconTrack_organizationId_locationId_track_idx" ON "TmsReconTrack"("organizationId", "locationId", "track");

-- CreateIndex
CREATE INDEX "TmsReconMilestone_organizationId_locationId_status_idx" ON "TmsReconMilestone"("organizationId", "locationId", "status");

-- CreateIndex
CREATE INDEX "TmsReconMilestone_repairOrderId_kind_idx" ON "TmsReconMilestone"("repairOrderId", "kind");

-- CreateIndex
CREATE INDEX "TmsReconMilestone_ownerUserId_status_idx" ON "TmsReconMilestone"("ownerUserId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TmsReconMilestone_lifecycleId_kind_key" ON "TmsReconMilestone"("lifecycleId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "TmsReconSettings_organizationId_locationId_key" ON "TmsReconSettings"("organizationId", "locationId");

-- AddForeignKey
ALTER TABLE "TmsReconTrack" ADD CONSTRAINT "TmsReconTrack_repairOrderId_fkey" FOREIGN KEY ("repairOrderId") REFERENCES "RepairOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TmsReconMilestone" ADD CONSTRAINT "TmsReconMilestone_repairOrderId_fkey" FOREIGN KEY ("repairOrderId") REFERENCES "RepairOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TmsReconMilestone" ADD CONSTRAINT "TmsReconMilestone_lifecycleId_fkey" FOREIGN KEY ("lifecycleId") REFERENCES "ShopReconLifecycle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TmsReconSettings" ADD CONSTRAINT "TmsReconSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TmsReconSettings" ADD CONSTRAINT "TmsReconSettings_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
