CREATE TABLE "RepairPriorityComment" (
    "id" TEXT NOT NULL,
    "priorityId" TEXT NOT NULL,
    "authorUserId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RepairPriorityComment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RepairPriorityComment_priorityId_authorUserId_requestId_key" ON "RepairPriorityComment"("priorityId", "authorUserId", "requestId");
CREATE INDEX "RepairPriorityComment_priorityId_createdAt_id_idx" ON "RepairPriorityComment"("priorityId", "createdAt", "id");
CREATE INDEX "RepairPriorityComment_authorUserId_idx" ON "RepairPriorityComment"("authorUserId");

ALTER TABLE "RepairPriorityComment" ADD CONSTRAINT "RepairPriorityComment_priorityId_fkey" FOREIGN KEY ("priorityId") REFERENCES "RepairPriority"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RepairPriorityComment" ADD CONSTRAINT "RepairPriorityComment_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
