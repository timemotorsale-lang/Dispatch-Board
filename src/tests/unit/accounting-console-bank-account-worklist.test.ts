import { describe, expect, it } from "vitest";
import { bankAccountWorklist, latestBankStatements, validWorklistMonth } from "@/lib/accounting-console/bank-account-worklist";
import { emptyAccountingState, type AccountingBatch, type AccountingState } from "@/lib/accounting-console/types";

const stamp = "2026-02-01T10:00:00Z";
const account = (id: string, name: string, openedOn?: string) =>
  ({ id, name, openedOn, institution: "WELLS_FARGO" as const, kind: "BANK" as const, testFeed: "DISCONNECTED" as const, createdAt: stamp });
function batch(state: AccountingState, accountId: string, kind: "BANK" | "WAVE", from: string, to: string) {
  const value: AccountingBatch = { id: accountId + kind + from, accountId, kind, from, to, at: stamp, label: kind, digest: kind, count: 0, openingCents: 0, endingCents: 0 };
  state.batches.push(value);
  return value;
}

describe("bank account worklist", () => {
  it("keeps different accounts at the same institution and never substitutes a newer file for the selected month", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("a", "Operating checking"), account("b", "Reserve checking"), account("c", "Later account", "2026-01-10"));
    batch(state, "a", "BANK", "2025-12-01", "2025-12-31");
    batch(state, "b", "BANK", "2026-01-01", "2026-01-31");
    const byId = Object.fromEntries(bankAccountWorklist(state, "2025-12", "2026-02").map(row => [row.account.id, row]));
    expect(byId.a).toMatchObject({ action: "Import Wave report", item: { from: "2025-12-01", to: "2025-12-31" } });
    expect(byId.b).toMatchObject({ action: "Import statement", latest: { to: "2026-01-31" }, item: { from: "2025-12-01" } });
    expect(byId.c).toMatchObject({ action: "View opening month", status: "Not open for this month" });
    expect(validWorklistMonth("")).toBe("2025-12");
  });

  it("uses statement end date first and import time second, ignoring Wave and processor files", () => {
    const state = emptyAccountingState();
    batch(state, "a", "BANK", "2025-12-01", "2025-12-31").at = "2026-04-01T00:00:00Z";
    const newerPeriod = batch(state, "a", "BANK", "2026-01-01", "2026-01-31");
    state.batches.push({ ...newerPeriod, id: "correction", at: "2026-02-02T00:00:00Z", endingCents: null });
    batch(state, "a", "WAVE", "2026-02-01", "2026-02-28");
    const zero = batch(state, "b", "BANK", "2026-01-01", "2026-01-31");
    state.batches.push({ ...zero, id: "processor", kind: "PROCESSOR", to: "2026-02-28" });
    const latest = latestBankStatements(state.batches);
    expect(latest.get("a")).toMatchObject({ id: "correction", endingCents: null });
    expect(latest.get("b")).toMatchObject({ id: zero.id, endingCents: 0 });
    expect(latest.get("missing")).toBeUndefined();
  });

  it("does not advertise signed off when December opening evidence is missing", () => {
    const state = emptyAccountingState();
    state.accounts.push(account("a", "Operating"));
    const bank = batch(state, "a", "BANK", "2025-12-01", "2025-12-31");
    const wave = batch(state, "a", "WAVE", "2025-12-01", "2025-12-31");
    state.closes.push({ id: "closed", accountId: "a", from: bank.from, to: bank.to, bankBatchId: bank.id, waveBatchId: wave.id, status: "CLOSED", at: stamp, actor: "reviewer" });
    expect(bankAccountWorklist(state, "2025-12", "2026-02")[0]).toMatchObject({ destination: "opening", status: "Opening evidence missing" });
  });
});
