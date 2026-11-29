import { describe, expect, it } from "vitest";
import { guidedCloseStatus, requiredCloseTasks } from "@/lib/accounting-console/guided-close";
import { emptyAccountingState } from "@/lib/accounting-console/types";
import { applyAccountingCommand } from "@/server/accounting-console/workflow";

const month = "2025-12";
const now = new Date("2026-02-15T13:00:00Z");
const staff = { canReview: false, canManage: false, user: { id: "bookkeeper" } } as Parameters<typeof applyAccountingCommand>[2];
const reviewer = { ...staff, canReview: true, user: { ...staff.user, id: "reviewer" } };
const period = { from: "2025-12-01", to: "2025-12-31" };
const evidence = (task: string) => ({ action: "CLOSE_REVIEW_EVIDENCE", month, task, reference: task + " worksheet" });
const sign = { action: "CLOSE_REVIEW_SIGN", month, reference: "Official month-end reports" };
const reopen = { action: "CLOSE_REVIEW_REOPEN", month, reason: "Statement cutoff evidence changed" };

function fixture() {
  const state = emptyAccountingState();
  state.accounts.push({ id: "checking", name: "Operating checking", kind: "BANK", testFeed: "DISCONNECTED", createdAt: now.toISOString() });
  for (const kind of ["BANK", "WAVE"] as const) {
    state.batches.push({ id: kind, label: kind, kind, accountId: "checking", ...period, openingCents: 1000, endingCents: 1000, count: 0, at: now.toISOString(), digest: kind });
  }
  state.closes.push({ id: "sign-1", accountId: "checking", ...period, bankBatchId: "BANK", waveBatchId: "WAVE", status: "CLOSED", actor: "reviewer", at: now.toISOString() });
  return state;
}

describe("guided close checklist", () => {
  it("adds only the reviews required by the selected calendar month", () => {
    expect(requiredCloseTasks("2026-02")).toEqual(["receivables", "payables", "vehicles", "adjustments"]);
    expect(requiredCloseTasks("2026-03")).toContain("quarter");
    expect(requiredCloseTasks("2026-03")).not.toContain("year");
    expect(requiredCloseTasks("2026-12").slice(-2)).toEqual(["quarter", "year"]);
    expect(requiredCloseTasks("not-a-month")).toEqual([]);
  });

  it("records support by month and refuses a pending, incomplete, or unauthorized sign-off", () => {
    const state = fixture();
    expect(() => applyAccountingCommand(state, { ...evidence("receivables"), month: "2026-02" }, staff, now)).toThrow(/finished month/);
    expect(() => applyAccountingCommand(state, { ...evidence("not a task") }, staff, now)).toThrow(/checklist item/);
    expect(() => applyAccountingCommand(state, sign, staff, now)).toThrow(/authorized accounting reviewer/);
    requiredCloseTasks(month).forEach(task => applyAccountingCommand(state, evidence(task), staff, now));
    expect(applyAccountingCommand(state, evidence("vehicles"), staff, now)).toMatchObject({ unchanged: true });
    expect(() => applyAccountingCommand(state, sign, reviewer, now)).toThrow(/carryover gaps/);
    state.accounts[0].backfillOpening = { on: period.from, bankCents: 1000, waveCents: 1000, reference: "Opening schedules", actor: "reviewer", at: now.toISOString() };
    expect(guidedCloseStatus(state, month, "2026-02")).toMatchObject({ ready: true });
    expect(guidedCloseStatus(state, "2026-01", "2026-02").missingTasks).toHaveLength(4);
  });

  it("preserves reviewed report and account references then flags a reopened bank sign-off", () => {
    const state = fixture();
    state.accounts[0].backfillOpening = { on: period.from, bankCents: 1000, waveCents: 1000, reference: "Opening schedules", actor: "reviewer", at: now.toISOString() };
    expect(() => applyAccountingCommand(state, sign, reviewer, now)).toThrow(/every checklist item/);
    requiredCloseTasks(month).forEach(task => applyAccountingCommand(state, evidence(task), staff, now));
    applyAccountingCommand(state, sign, reviewer, now);
    expect(state.guidedCloses?.[month].signoffs[0]).toMatchObject({
      reference: sign.reference,
      accounts: [{ closeId: "sign-1", bankBatchId: "BANK", waveBatchId: "WAVE", statementEnding: 1000, waveEnding: 1000, difference: 0 }],
      tasks: { payables: { reference: "payables worksheet", actor: "bookkeeper" } }
    });
    expect(() => applyAccountingCommand(state, { ...evidence("payables"), reference: "new report" }, staff, now)).toThrow(/signed off/);
    state.closes[0].status = "REOPENED";
    expect(guidedCloseStatus(state, month, "2026-02")).toMatchObject({ stale: true, ready: false });
    expect(() => applyAccountingCommand(state, reopen, staff, now)).toThrow(/authorized accounting reviewer/);
    applyAccountingCommand(state, reopen, reviewer, now);
    expect(guidedCloseStatus(state, month, "2026-02")).toMatchObject({ active: undefined, ready: false });
    expect(state.guidedCloses?.[month]).toMatchObject({ tasks: {}, signoffs: [{ reference: sign.reference, reopened: { reason: reopen.reason } }] });
  });
});
