ALTER TABLE "WorkdayDailyFocusItem" ADD COLUMN "steps" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE UNIQUE INDEX "WorkdayDailyFocusItem_shared_priority_key"
ON "WorkdayDailyFocusItem"("workbookId", "sourceId")
WHERE "sourceType" = 'DAILY_PRIORITY' AND "sourceId" IS NOT NULL;
