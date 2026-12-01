CREATE TABLE "DailyPriorityGroup" (
    "id" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DailyPriorityGroup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DailyPriorityGroup_locationId_authorId_requestId_key" ON "DailyPriorityGroup"("locationId", "authorId", "requestId");
CREATE UNIQUE INDEX "DailyPriorityGroup_id_locationId_key" ON "DailyPriorityGroup"("id", "locationId");
CREATE INDEX "DailyPriorityGroup_authorId_idx" ON "DailyPriorityGroup"("authorId");
ALTER TABLE "DailyPriorityGroup" ADD CONSTRAINT "DailyPriorityGroup_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DailyPriorityGroup" ADD CONSTRAINT "DailyPriorityGroup_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "RepairPriority"
    ALTER COLUMN "checklistItemId" DROP NOT NULL,
    ALTER COLUMN "sourceKey" DROP NOT NULL,
    ADD COLUMN "groupId" TEXT,
    ADD COLUMN "groupPosition" INTEGER;
CREATE UNIQUE INDEX "RepairPriority_groupId_groupPosition_key" ON "RepairPriority"("groupId", "groupPosition");
ALTER TABLE "RepairPriority" ADD CONSTRAINT "RepairPriority_groupId_locationId_fkey" FOREIGN KEY ("groupId", "locationId") REFERENCES "DailyPriorityGroup"("id", "locationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RepairPriority" ADD CONSTRAINT "RepairPriority_source_kind_check" CHECK (
    ("groupId" IS NULL AND "groupPosition" IS NULL AND "checklistItemId" IS NOT NULL AND "sourceKey" IS NOT NULL)
    OR ("groupId" IS NOT NULL AND "groupPosition" IS NOT NULL AND "groupPosition" >= 0 AND "checklistItemId" IS NULL AND "sourceKey" IS NULL)
);
