import { describe, expect, it } from "vitest";

import { analyticalAging, buildQueue, compareQueue, inTab, matchesSearch, parseAnalyticalAging, queueReason, queueSummary, watchingPayment, type QueueFacts } from "@/features/collections/domain/queue";
import { csvCell } from "@/features/collections/server/account-service";

function facts(overrides: Partial<QueueFacts>): QueueFacts {
  return {
    id: "a", buyerName: "Sample, Alex", dealNumber: "D-1", stockNumber: "TST1", vehicleDescription: "2014 Fake", phone: "+16125550101",
    accountType: "LEASE_TO_OWN", status: "PAST_DUE", bucket: "LATE_6_14", daysPastDue: 10, amountDueCents: 10000, assignedCollectorUserId: "owner",
    lastContactAt: null, nextActionAt: null, customerLinked: true, vehicleLinked: true, missingFromImport: false, activeFlags: [],
    brokenPromise: false, promiseDueToday: false, reportedNotFound: false, insuranceProblem: false, unreadInbound: 0, ...overrides
  };
}

describe("collections queue", () => {
  it("filters unassigned accounts separately from a specific collector", () => {
    const rows = [facts({ id: "unowned", assignedCollectorUserId: null }), facts({ id: "owned", assignedCollectorUserId: "owner" })];
    expect(buildQueue(rows, { collector: "unassigned" }).rows.map(r => r.id)).toEqual(["unowned"]);
    expect(buildQueue(rows, { collector: "owner" }).rows.map(r => r.id)).toEqual(["owned"]);
  });
  it("sorts broken promises, then payments not found, then days late, then amount due", () => {
    const rows = [
      facts({ id: "dpd90", daysPastDue: 90 }),
      facts({ id: "notFound", reportedNotFound: true, daysPastDue: 2 }),
      facts({ id: "broken", brokenPromise: true, daysPastDue: 1 }),
      facts({ id: "dpd90big", daysPastDue: 90, amountDueCents: 99999 })
    ].sort(compareQueue);
    expect(rows.map(r => r.id)).toEqual(["broken", "notFound", "dpd90big", "dpd90"]);
  });

  it("puts accounts with an unread customer text on top", () => {
    const rows = [facts({ id: "broken", brokenPromise: true }), facts({ id: "texted", unreadInbound: 1, daysPastDue: 0 })].sort(compareQueue);
    expect(rows[0].id).toBe("texted");
  });

  it("keeps frozen accounts out of every tab except Frozen/flagged", () => {
    const frozen = facts({ status: "BANKRUPTCY_FROZEN", activeFlags: ["BANKRUPTCY"], brokenPromise: true });
    expect(inTab(frozen, "PAST_DUE")).toBe(false);
    expect(inTab(frozen, "BROKEN")).toBe(false);
    expect(inTab(frozen, "FLAGGED")).toBe(true);
  });

  it("fills each tab from the right facts", () => {
    expect(inTab(facts({ status: "DISABLE_ELIGIBLE" }), "DISABLE")).toBe(true);
    expect(inTab(facts({ status: "REPO_REVIEW" }), "REPO")).toBe(true);
    expect(inTab(facts({ customerLinked: false }), "NEEDS_REVIEW")).toBe(true);
    expect(inTab(facts({ missingFromImport: true }), "MISSING")).toBe(true);
    expect(inTab(facts({ insuranceProblem: true }), "INSURANCE")).toBe(true);
    expect(inTab(facts({ daysPastDue: 0, status: "CURRENT" }), "PAST_DUE")).toBe(false);
    expect(inTab(facts({ status: "REPOSSESSED" }), "PAST_DUE")).toBe(false);
  });

  it("searches by name, deal, stock and phone digits", () => {
    const row = facts({});
    expect(matchesSearch(row, "alex")).toBe(true);
    expect(matchesSearch(row, "d-1")).toBe(true);
    expect(matchesSearch(row, "tst1")).toBe(true);
    expect(matchesSearch(row, "555-0101")).toBe(true);
    expect(matchesSearch(row, "nobody")).toBe(false);
  });

  it("filters and counts", () => {
    const all = [facts({ id: "1", accountType: "BHPH" }), facts({ id: "2" }), facts({ id: "3", status: "DISABLE_ELIGIBLE" })];
    const result = buildQueue(all, { tab: "PAST_DUE", type: "BHPH" });
    expect(result.rows.map(r => r.id)).toEqual(["1"]);
    expect(result.counts.PAST_DUE).toBe(3);
    expect(result.counts.DISABLE).toBe(1);
  });

  it("separates actionable routine work from restricted and status-review records", () => {
    const today = "2026-12-20";
    const rows = [
      facts({ id: "ordinary" }),
      facts({ id: "due-promise", daysPastDue: 0, promiseDueToday: true }),
      facts({ id: "due-followup", daysPastDue: 0, nextActionAt: "2026-12-20T06:00:00Z" }),
      facts({ id: "due-payment", daysPastDue: 0, dueDate: today }),
      facts({ id: "future-followup", daysPastDue: 0, nextActionAt: "2026-12-21T06:00:00Z" }),
      facts({ id: "reply", daysPastDue: 0, unreadInbound: 1 }),
      facts({ id: "missing", missingFromImport: true }),
      facts({ id: "attorney", activeFlags: ["ATTORNEY_REPRESENTED"] }),
      facts({ id: "restricted", activeFlags: ["CONTACT_RESTRICTED"], activeFlagScopes: ["NO_CALL"] }),
      facts({ id: "dispute", activeFlags: ["DISPUTE"] }),
      facts({ id: "deceased", activeFlags: ["DECEASED"] }),
      facts({ id: "frozen", status: "BANKRUPTCY_FROZEN" }),
      facts({ id: "recovery", status: "REPO_ASSIGNED" }),
      facts({ id: "repossessed", status: "REPOSSESSED" })
    ];
    const work = buildQueue(rows, { tab: "WORK" }, today);
    expect(work.rows.map(r => r.id)).toEqual(["reply", "due-promise", "due-followup", "due-payment", "ordinary"]);
    expect(work.counts.WORK).toBe(5);
    expect(buildQueue(rows, { tab: "PAST_DUE" }, today).rows.some(r => r.id === "attorney")).toBe(true);
    expect(buildQueue(rows, { tab: "ALL" }, today).rows).toHaveLength(rows.length);
    expect(queueReason(rows.find(r => r.id === "dispute")!, today).text).toMatch(/dispute.*review/i);
    const scheduled = rows.find(r => r.id === "due-payment")!;
    expect(queueReason(scheduled, today).text).toBe("Payment due today: watch payment");
    expect(watchingPayment(scheduled, today)).toBe(true);
    expect(watchingPayment({ ...scheduled, brokenPromise: true }, today)).toBe(false);
  });

  it("uses the exact report tab population for queue summary totals", () => {
    const today = "2026-12-20";
    const rows = [facts({}), facts({ id: "repo", status: "REPOSSESSED", amountDueCents: 20000 }), facts({ id: "frozen", status: "BANKRUPTCY_FROZEN", brokenPromise: true, promiseDueToday: true }), facts({ id: "due", brokenPromise: true, promiseDueToday: true })];
    const summary = queueSummary(rows, today);
    for (const [field, tab] of [["pastDueAccounts", "PAST_DUE"], ["brokenPromises", "BROKEN"], ["promisesDueToday", "PROMISES_TODAY"]] as const) {
      expect(summary[field]).toBe(buildQueue(rows, { tab }, today).rows.length);
    }
    expect(summary.pastDueCents).toBe(20000);
  });

  it("uses fixed analytical aging boundaries without changing operational buckets", () => {
    const days = [-1, 0, 1, 30, 31, 60, 61, 90, 91, 150];
    expect(days.map(analyticalAging)).toEqual(["CURRENT", "CURRENT", "D1_30", "D1_30", "D31_60", "D31_60", "D61_90", "D61_90", "D91_PLUS", "D91_PLUS"]);
    expect(parseAnalyticalAging("D91_PLUS")).toBe("D91_PLUS");
    expect(parseAnalyticalAging("D61_PLUS")).toBe("");
    const rows = days.map(d => facts({ id: String(d), daysPastDue: d, bucket: "D61_PLUS" }));
    expect(buildQueue(rows, { tab: "ALL", aging: "D61_90" }).rows.map(r => r.id)).toEqual(["90", "61"]);
    expect(buildQueue(rows, { tab: "ALL", aging: "D91_PLUS", bucket: "CURRENT" }).rows).toHaveLength(0);
    expect(buildQueue(rows, { tab: "ALL", bucket: "D61_PLUS" }).rows).toHaveLength(rows.length);
  });
});

describe("CSV export safety", () => {
  it("escapes commas and quotes and blocks spreadsheet formulas", () => {
    expect(csvCell("Doe, Pat")).toBe('"Doe, Pat"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("  =HYPERLINK(1)")).toBe("'  =HYPERLINK(1)");
    expect(csvCell("a\rb")).toBe('"a\rb"');
    expect(csvCell(null)).toBe("");
  });
});
