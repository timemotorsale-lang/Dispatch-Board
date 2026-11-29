import { describe, expect, it } from "vitest";
import { linkedTransferRows, possiblePayoutRows, suggestedTransfers, transferCandidates } from "@/lib/accounting-console/internal-transfers";
import { emptyAccountingState, type AccountingRow } from "@/lib/accounting-console/types";

const row = (id: string, accountId: string, cents: number, date = "2025-12-31"): AccountingRow =>
  ({ id, accountId, cents, date, kind: "BANK", status: "POSTED", description: "Transfer", sourceKey: null, batchIds: [] });

describe("internal transfer candidates", () => {
  const out = row("out", "bank", -2000), incoming = row("in", "card", 2000, "2026-01-02");
  it("suggests a unique pair across a year boundary but not an ambiguous one", () => {
    expect(suggestedTransfers([out, incoming])).toEqual([{ out, incoming }]);
    expect(suggestedTransfers([out, incoming, row("other", "third", 2000)])).toEqual([]);
    expect(suggestedTransfers([out, row("same", "bank", 2000)])).toEqual([]);
  });
  it("does not flag an already matched processor group as competing evidence", () => {
    const state = emptyAccountingState();
    state.rows.push(incoming, { ...incoming, id: "processor", kind: "PROCESSOR", group: "payout" });
    expect(possiblePayoutRows(state).has("in")).toBe(true);
    state.matches.push({ id: "settled", accountId: "card", bankIds: ["original-bank-row"], bookIds: [], processorIds: ["processor"], actor: "reviewer", at: "2026-01-02" });
    expect(possiblePayoutRows(state).has("in")).toBe(false);
  });
  it("excludes linked, allocated, closed and processor-paid rows", () => {
    const state = emptyAccountingState();
    state.rows.push(out, incoming, row("allocated", "bank", -100), row("processor", "bank", 300), row("locked", "closed", 200));
    state.allocations.push({ id: "allocation", rowId: "allocated", status: "DRAFT", createdBy: "staff", at: "2026-01-02", lines: [] });
    state.matches.push({ id: "settlement", accountId: "bank", bankIds: ["processor"], bookIds: [], processorIds: ["processor-source"], actor: "staff", at: "2026-01-02" });
    state.closes.push({ id: "close", accountId: "closed", from: "2025-12-01", to: "2025-12-31", bankBatchId: "bank", waveBatchId: "wave", status: "CLOSED", at: "2026-01-02", actor: "reviewer" });
    expect(transferCandidates(state)).toEqual([out, incoming]);
    state.transfers = [{ id: "linked", outId: out.id, inId: incoming.id, reference: "matched evidence", at: "2026-01-02", actor: "staff" }];
    expect([...linkedTransferRows(state)]).toEqual(["out", "in"]);
    expect(transferCandidates(state)).toEqual([]);
  });
});
