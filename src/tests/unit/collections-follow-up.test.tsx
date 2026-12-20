import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { followUpBlockReason, followUpBoardDate, followUpDateLabel, parseFollowUpDate } from "@/features/collections/domain/follow-up";
import { addDays, chicagoToday } from "@/features/collections/domain/money-dates";
import { DEFAULT_COLLECTIONS_SETTINGS } from "@/features/collections/domain/settings";
import { wantedAccountTasks, type AccountTaskFacts } from "@/features/collections/domain/tasks";
import { FollowUpPanel } from "@/features/collections/ui/account-follow-up-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const facts: AccountTaskFacts = {
  daysPastDue: 0, inactive: false, activeFlags: [], bankruptcyFlaggedAt: null, lastBrokenAt: null, arrangementAfterBroken: false,
  lastNotFoundAt: null, starter: null, lastArrangementAt: null, repo: null, insurance: null,
  belowThresholdSince: { disable: null, twoWeek: null, thirtyDay: null, repo: null }
};
const due = parseFollowUpDate("2026-12-29")!;

describe("scheduled Collections follow-ups", () => {
  it("interprets the selected calendar day in Chicago, including summer time", () => {
    expect(due.toISOString()).toBe("2026-12-29T23:00:00.000Z");
    expect(parseFollowUpDate("2026-07-01")?.toISOString()).toBe("2026-07-01T22:00:00.000Z");
    expect(() => parseFollowUpDate("2026-02-30")).toThrow(/valid follow-up date/);
    expect(() => parseFollowUpDate("2026-12-29T17:00")).toThrow(/valid follow-up date/);
    expect(parseFollowUpDate(null)).toBeNull();
    expect(() => parseFollowUpDate(undefined)).toThrow(/valid follow-up date/);
  });

  it("shows due dates and keeps overdue work on today's board", () => {
    expect(followUpBoardDate(due, "2026-12-20")).toBe("2026-12-29");
    expect(followUpBoardDate(due, "2026-12-30")).toBe("2026-12-30");
    expect(followUpDateLabel(due.toISOString(), "2026-12-30")).toBe("Overdue");
    expect(followUpDateLabel(due.toISOString(), "2026-12-29")).toBe("Due today");
    expect(followUpDateLabel(due.toISOString(), "2026-12-20")).toBe("Scheduled");
  });

  it("generates exactly one explicit reminder even on a current account, but never when frozen or inactive", () => {
    const scheduled = { ...facts, nextActionAt: due };
    expect(wantedAccountTasks(scheduled, DEFAULT_COLLECTIONS_SETTINGS).map(w => w.reason)).toEqual(["SCHEDULED_FOLLOW_UP"]);
    expect(wantedAccountTasks({ ...scheduled, activeFlags: ["BANKRUPTCY"] }, DEFAULT_COLLECTIONS_SETTINGS).map(w => w.reason)).toEqual(["BANKRUPTCY_ATTORNEY_REVIEW"]);
    expect(wantedAccountTasks({ ...scheduled, activeFlags: ["DECEASED"] }, DEFAULT_COLLECTIONS_SETTINGS)).toEqual([]);
    expect(wantedAccountTasks({ ...scheduled, inactive: true }, DEFAULT_COLLECTIONS_SETTINGS)).toEqual([]);
    expect(followUpBlockReason({ status: "REPOSSESSED" }, [])).toMatch(/no longer active/);
  });

  it("exposes saved date and task owner, plus reschedule and completion controls", () => {
    const date = parseFollowUpDate(addDays(chicagoToday(), 1))!.toISOString();
    const html = renderToStaticMarkup(<FollowUpPanel d={{ account: { id: "acct", nextActionAt: date }, activeFlags: [], followUpTask: { id: "task-id", assignedUserName: "Eva Collector", status: "NOT_STARTED", ownerEligible: true } }} />);
    expect(html).toContain("Eva Collector");
    expect(html).toContain("/tasks/task-id");
    expect(html).toContain("Reschedule / save");
    expect(html).toContain("Mark follow-up complete");
    expect(html).toContain(addDays(chicagoToday(), 1));
  });

  it("shows the freeze and unavailable staff exception without exposing the scheduling form", () => {
    const html = renderToStaticMarkup(<FollowUpPanel d={{ account: { id: "acct", nextActionAt: due.toISOString(), status: "BANKRUPTCY_FROZEN" }, activeFlags: [{ type: "BANKRUPTCY" }], followUpTask: { id: "task-id", assignedUserName: "Old owner", status: "NOT_STARTED", ownerEligible: false } }} />);
    expect(html).toContain("Bankruptcy freeze");
    expect(html).toContain("Ask a manager to reassign the account");
    expect(html).not.toContain("Reschedule / save");
    expect(html).toContain("Remove follow-up");
  });
});
