import { describe, expect, it, vi } from "vitest";
import { draftReportCalendar } from "@/lib/reporting/calendar";
import { generateDailyCarryoverForBoardDate } from "@/server/services/daily-carryover";

const db = vi.hoisted(() => ({ reports: vi.fn(), findTask: vi.fn(), createTask: vi.fn(), findLinks: vi.fn().mockResolvedValue([]) }));
vi.mock("@/server/db/client", () => ({ prisma: {
  staffDailyReport: { findMany: db.reports },
  task: { findUnique: db.findTask, create: db.createTask },
  collectionTaskLink: { findMany: db.findLinks },
} }));
vi.mock("@/server/reporting/calendar-service", () => ({ loadReportingCalendar: async () => draftReportCalendar }));
vi.mock("@/lib/staff-execution-flags", () => ({ getStaffExecutionFlags: () => ({ enabled: true, endOfDayReportEnabled: true }) }));

const record = (covered: string, submitted: string, id: string) => ({
  id, submittedAt: new Date(submitted),
  staffDay: { userId: "staff", boardDay: { date: new Date(covered + "T00:00:00Z") } },
  sourceSnapshot: { carryover: [{ id, title: id, ownerUserId: "staff", status: "NOT_STARTED", priority: "MEDIUM", workflowArea: "SALES" }] }
});

describe("daily carryover selection", () => {
  it("takes the latest covered day's timely version and ignores late corrections and old reports", async () => {
    db.findTask.mockResolvedValue(null);
    db.createTask.mockClear();
    db.reports.mockResolvedValue([
      record("2026-12-12", "2026-12-14T17:00:00Z", "late-correction"),
      record("2026-12-12", "2026-12-13T02:00:00Z", "saturday"),
      record("2026-12-11", "2026-12-14T18:00:00Z", "late-friday")
    ]);
    await expect(generateDailyCarryoverForBoardDate("2026-12-15", "target")).resolves.toMatchObject({ createdCount: 1 });
    expect(db.createTask).toHaveBeenCalledWith({ data: expect.objectContaining({ carryoverSourceTaskId: "saturday" }) });
    expect(db.reports).toHaveBeenCalledWith(expect.objectContaining({ orderBy: expect.arrayContaining([{ staffDay: { boardDay: { date: "desc" } } }]) }));
  });
  it("does not create tasks from a late legacy submission even when it is the only report", async () => {
    db.createTask.mockClear();
    db.reports.mockResolvedValue([record("2026-12-11", "2026-12-14T18:00:00Z", "late-friday")]);
    await expect(generateDailyCarryoverForBoardDate("2026-12-15", "target")).resolves.toMatchObject({ createdCount: 0 });
    expect(db.createTask).not.toHaveBeenCalled();
  });
  it("keeps a Collections scheduled follow-up as its one linked task instead of cloning it", async () => {
    db.createTask.mockClear();
    db.reports.mockResolvedValue([record("2026-12-12", "2026-12-13T02:00:00Z", "follow-up")]);
    db.findLinks.mockResolvedValueOnce([{ taskId: "follow-up" }]);
    await expect(generateDailyCarryoverForBoardDate("2026-12-15", "target")).resolves.toMatchObject({ createdCount: 0, skippedCount: 1 });
    expect(db.createTask).not.toHaveBeenCalled();
  });
});
