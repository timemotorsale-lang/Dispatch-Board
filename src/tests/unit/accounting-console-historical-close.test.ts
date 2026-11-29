import { describe, expect, it } from "vitest";
import { historicalReview, historicalStart } from "@/lib/accounting-console/historical-close";
import { emptyAccountingState, type AccountingState } from "@/lib/accounting-console/types";

const account = (id: string, openedOn?: string) => ({ id, name: id, kind: "BANK" as const, testFeed: "DISCONNECTED" as const, createdAt: "2026-11-01T00:00:00Z", openedOn });
function pair(state: AccountingState, accountId: string, from: string, to: string, open: number, end: number) {
  const id = accountId + from;
  const at = "2026-11-01T00:00:00Z";
  for (const kind of ["BANK", "WAVE"] as const) state.batches.push({ id: id + kind, accountId, kind, from, to, label: kind, openingCents: open, endingCents: end, at, count: 0, digest: id + kind });
  state.closes.push({ id, accountId, from, to, status: "CLOSED", bankBatchId: id + "BANK", waveBatchId: id + "WAVE", actor: "review", at });
}

describe("historical backfill", () => {
  it("starts December 2025, crosses the year, and excludes the current incomplete month", () => {
    const state = emptyAccountingState();
    state.accounts.push({ ...account("main"), backfillOpening: { on: "2025-12-01", bankCents: 100, waveCents: 100, reference: "November evidence", actor: "reviewer", at: "2026-11-01" } }, account("new in Jan", "2026-01-15"));
    pair(state, "main", "2025-12-01", "2025-12-31", 100, 200);
    pair(state, "main", "2026-01-01", "2026-01-31", 200, 300);
    pair(state, "new in Jan", "2026-01-15", "2026-01-31", 0, 100);
    expect(historicalReview(state, historicalStart, "2026-02").map(row => [row.month, row.applicable, row.complete])).toEqual([
      ["2025-12", 1, true], ["2026-01", 2, true]
    ]);
  });

  it("uses the November ending balances as an opening anchor when available", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("main"));
    pair(state, "main", "2025-11-01", "2025-11-30", 0, 100);
    pair(state, "main", "2025-12-01", "2025-12-31", 99, 200);
    expect(historicalReview(state, historicalStart, "2026-01")[0]).toMatchObject({ complete: false, continuity: [{ id: "main" }] });
  });

  it("does not accept unknown coverage, partial or reopened closes, or mismatched carryover", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("main"));
    pair(state, "main", "2025-12-01", "2025-12-31", 100, 200);
    pair(state, "main", "2026-01-01", "2026-01-31", 199, 300);
    const history = historicalReview(state, historicalStart, "2026-02");
    expect(history[0]).toMatchObject({ complete: false, baselineMissing: ["main"] });
    expect(history[1]).toMatchObject({ complete: false, signed: 1, continuity: [{ id: "main" }] });
    state.closes[0].status = "REOPENED";
    expect(historicalReview(state, historicalStart, "2026-02")[0]).toMatchObject({ complete: false, signed: 0 });
    expect(historicalReview(state, historicalStart, "2026-02")[1]).toMatchObject({ complete: false, priorMissing: ["main"] });
    state.accounts.push(account("late addition"));
    pair(state, "late addition", "2025-12-02", "2025-12-31", 0, 0);
    expect(historicalReview(state, historicalStart, "2026-02")[0]).toMatchObject({ complete: false, missing: ["main", "late addition"] });
  });
});
