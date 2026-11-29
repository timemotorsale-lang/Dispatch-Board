import { describe, expect, it } from "vitest";
import { closeMonthRange, monthlyCloseQueue, signedMonthBalances } from "@/lib/accounting-console/month-close";
import { emptyAccountingState, type AccountingBatch, type AccountingState } from "@/lib/accounting-console/types";

const period = { from: "2026-11-01", to: "2026-11-30" };
const day = "2026-11-03T10:00:00Z";
const account = (id: string, createdAt = day) => ({ id, name: id, kind: "BANK" as const, testFeed: "DISCONNECTED" as const, createdAt });
function reports(state: AccountingState, accountId: string) {
  for (const kind of ["BANK", "WAVE"] as const) {
    const id = accountId + kind;
    const batch: AccountingBatch = { id, kind, accountId, label: kind, ...period, openingCents: 0, endingCents: 0, count: 0, at: day, digest: id };
    state.batches.push(batch);
  }
}

describe("cross-account monthly close work queue", () => {
  it("uses exact inclusive month dates including leap years", () => {
    expect(closeMonthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(closeMonthRange("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(closeMonthRange("2026-00")).toBeNull();
  });
  it("excludes only accounts known to open later and surfaces unknown historical coverage", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("a"), account("b"), { ...account("future", "2026-12-05"), openedOn: "2026-12-05" }, account("unknown", "2026-12-05"), account("backfill", "2026-12-05"));
    reports(state, "a"); reports(state, "backfill");
    expect(monthlyCloseQueue(state, "2026-11").map(item => [item.account.id, item.stage, item.next])).toEqual([
      ["b", "blocked", "integrations"], ["unknown", "blocked", "integrations"], ["a", "ready", "close"], ["backfill", "ready", "close"]
    ]);
  });
  it("does not count partial reports as complete and immediately reflects reopen", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("a"));
    reports(state, "a");
    state.closes.push({ id: "sign", accountId: "a", ...period, bankBatchId: "aBANK", waveBatchId: "aWAVE", status: "CLOSED", actor: "reviewer", at: day });
    expect(monthlyCloseQueue(state, "2026-11")[0].stage).toBe("signed");
    state.closes[0].status = "REOPENED";
    expect(monthlyCloseQueue(state, "2026-11")[0].stage).toBe("ready");
    state.batches[0].to = "2026-11-15";
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ stage: "blocked", next: "integrations", difference: null });
  });
  it("withholds partial cash totals and keeps signed card balances separate", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("a"), account("b", "2026-12-15"), { ...account("card"), kind: "CARD" });
    for (const id of ["a", "b", "card"]) reports(state, id);
    state.batches = state.batches.map(batch => {
      const balance = batch.accountId === "card" ? -10000 : 40000;
      return { ...batch, openingCents: balance, endingCents: balance };
    });
    const close = (id: string) => state.closes.push({
      id, accountId: id, ...period, bankBatchId: id + "BANK", waveBatchId: id + "WAVE", status: "CLOSED", actor: "reviewer", at: day
    });
    close("a"); close("card");
    expect(signedMonthBalances(monthlyCloseQueue(state, "2026-11"))).toEqual({ cashCents: null, cardCents: -10000 });
    close("b");
    expect(signedMonthBalances(monthlyCloseQueue(state, "2026-11"))).toEqual({ cashCents: 80000, cardCents: -10000 });
  });
  it("uses the documented start for the first month and honors its exact sign-off", () => {
    const state = emptyAccountingState();
    state.accounts.push({ ...account("a"), openedOn: "2026-11-15" });
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ next: "integrations", from: "2026-11-15", to: "2026-11-30" });
    reports(state, "a");
    state.batches.forEach(batch => { batch.from = "2026-11-15"; });
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ stage: "ready", next: "close" });
    state.closes.push({ id: "first", accountId: "a", from: "2026-11-15", to: "2026-11-30", bankBatchId: "aBANK", waveBatchId: "aWAVE", status: "CLOSED", actor: "reviewer", at: day });
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ stage: "signed", next: "close" });
  });
  it("routes partial close overlaps to the exact review with or without full reports", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("a"));
    state.closes.push({ id: "partial", accountId: "a", from: "2026-11-01", to: "2026-11-15", bankBatchId: "partialBank", waveBatchId: "partialWave", status: "CLOSED", actor: "reviewer", at: day });
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ stage: "blocked", next: "close", overlapId: "partial" });
    reports(state, "a");
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ stage: "blocked", next: "close", overlapId: "partial" });
    state.closes[0].status = "REOPENED";
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ stage: "ready", next: "close" });
  });
  it("surfaces unresolved allocations even when both reports balance", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("a"));
    reports(state, "a");
    state.rows.push({ id: "staged", accountId: "a", kind: "BANK", date: "2026-11-15", description: "Captured separately", cents: -10, sourceKey: null, status: "POSTED", batchIds: [] });
    state.allocations.push({ id: "draft", rowId: "staged", lines: [], status: "DRAFT", createdBy: "staff", at: day });
    expect(monthlyCloseQueue(state, "2026-11")[0]).toMatchObject({ stage: "blocked", next: "allocations", difference: 0 });
  });
});
