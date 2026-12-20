import { describe, expect, it } from "vitest";
import { assertAvailableBatch, compareSettlement, currentSettlementBatches, parseSettlementAmount, prepareSettlement, readSettlement, settlementEntryKey, settlementStale, validateSettlementRange, type SavedSettlement, type SettlementEntry } from "@/features/collections/domain/settlement";

const day = "2026-12-18", today = "2026-12-20", fingerprint = "a".repeat(64);
const entry = (id: string, fields: Partial<SettlementEntry> = {}): SettlementEntry => ({ key: settlementEntryKey("IMPORTED_LEDGER", id), origin: "IMPORTED_LEDGER", id, accountRef: "DC-001", reference: id, aliases: [id.toUpperCase()], effectiveDate: day, type: "PAYMENT", amountCents: 10_000, source: "PROCESSOR", sourceFingerprint: fingerprint, ...fields });
const inputs = { from: day, to: day, source: "PROCESSOR", batchReference: "RUN-1", bankReference: "BANK-LINE-1", settledDate: today, received: "100.00", returned: "0", fees: "2.50", bankNet: "97.50", evidence: "Processor statement and bank line reviewed", note: "", confirmEvidence: true, requestId: "new-1", expectedId: null, entries: ["IMPORTED_LEDGER:p1"] };
const prepared = (input: Record<string, unknown> = {}, entries = [entry("p1")]) => prepareSettlement({ ...inputs, ...input }, entries, today, fingerprint);
const saved = (batch = prepared(), fields: Partial<SavedSettlement> = {}): SavedSettlement => ({ ...batch, id: "saved-1", userId: "manager", recordedAt: `${today}T12:00:00Z`, ...fields });

describe("external settlement review", () => {
  it("compares gross and returns independently from signed bank movement including fees", () => {
    const entries = [entry("p1"), entry("r1", { type: "RETURNED_PAYMENT", amountCents: 500 })];
    expect(compareSettlement(entries, 10000, 500, 250, 9250)).toMatchObject({ status: "MATCHED", expectedNetCents: 9250 });
    // Offset gross and return mismatches cannot be hidden by equal net cash.
    expect(compareSettlement(entries, 10100, 600, 250, 9250)).toMatchObject({ status: "DIFFERENCES", receivedVarianceCents: 100, returnedVarianceCents: 100, netVarianceCents: 0 });
    expect(compareSettlement([entries[1]], 0, 500, 100, -600)).toMatchObject({ status: "MATCHED", expectedNetCents: -600 });
  });
  it("requires dates, evidence confirmation, exact selected eligible entries and numeric cents", () => {
    expect(() => validateSettlementRange("2026-12-10", day, today)).toThrow();
    expect(() => validateSettlementRange(day, "2026-12-21", today)).toThrow();
    expect(() => prepared({ confirmEvidence: false })).toThrow();
    expect(() => prepared({ entries: ["IMPORTED_LEDGER:other"] })).toThrow();
    expect(() => prepared({}, [entry("p1", { source: "ZELLE" })])).toThrow();
    expect(() => parseSettlementAmount("12.005")).toThrow();
    expect(() => parseSettlementAmount("-1.00")).toThrow();
    expect(parseSettlementAmount("-1.01", true)).toBe(-101);
    expect(prepared().comparison.status).toBe("MATCHED");
  });
  it("keeps differences open even when gross net appears to reconcile; requires a note", () => {
    expect(() => prepared({ received: "101", returned: "1" })).toThrow(/follow-up/i);
    expect(prepared({ received: "101", returned: "1", note: "Unresolved report amount mismatch" }).comparison.status).toBe("DIFFERENCES");
  });
  it("prevents overlapping transaction or deposit claims, including normalized cross-source aliases after attachment", () => {
    const prior = saved();
    const attached = entry("new-id", { aliases: ["P1"], source: null });
    const next = prepared({ source: "ZELLE", batchReference: "RUN-2", bankReference: "BANK-LINE-2", entries: [attached.key] }, [attached]);
    expect(() => assertAvailableBatch(next, [prior])).toThrow(/source reference/);
    const other = prepared({ batchReference: "RUN-2", bankReference: " bank-line-1 ", entries: ["IMPORTED_LEDGER:p2"] }, [entry("p2")]);
    expect(() => assertAvailableBatch(other, [prior])).toThrow(/bank movement/);
    expect(() => assertAvailableBatch(next, [{ ...prior, state: "VOIDED" }])).not.toThrow();
    expect(() => prepared({ entries: ["IMPORTED_LEDGER:p1", "IMPORTED_LEDGER:p2"], received: "200", bankNet: "197.50" }, [entry("p1"), entry("p2", { aliases: ["P1"] })])).toThrow(/same source/);
  });
  it("permits separate original and return even when the report reuses the same reference", () => {
    const returned = entry("r1", { type: "RETURNED_PAYMENT", aliases: ["P1"], amountCents: 10000 });
    const next = prepared({ batchReference: "RUN-2", bankReference: "BANK-LINE-2", received: "0", returned: "100", fees: "0", bankNet: "-100", entries: [returned.key] }, [returned]);
    expect(() => assertAvailableBatch(next, [saved()])).not.toThrow();
    expect(next.comparison.status).toBe("MATCHED");
  });
  it("stales changed, reclassified, removed or attached evidence and retains its active claim", () => {
    expect(settlementStale(prepared(), [entry("p1")])).toBe(false);
    expect(settlementStale(prepared(), [entry("p1", { sourceFingerprint: "b".repeat(64) })])).toBe(true);
    expect(settlementStale(prepared(), [])).toBe(true);
    expect(settlementStale({ ...prepared(), state: "VOIDED" }, [])).toBe(false);
  });
  it("validates saved audit snapshots and fails closed on broken revision chains", () => {
    const initial = saved(), voided = saved({ ...prepared(), previousId: initial.id, state: "VOIDED", note: "Corrected evidence", requestId: "new-2" }, { id: "saved-2" });
    expect(readSettlement(prepared())).toMatchObject({ state: "ACTIVE" });
    expect(() => readSettlement({ ...prepared(), receivedCents: 20000 })).toThrow(/inconsistent/);
    expect(currentSettlementBatches([voided, initial])).toEqual([voided]);
    expect(() => currentSettlementBatches([voided])).toThrow();
    expect(() => currentSettlementBatches([voided, initial, { ...voided, id: "fork", requestId: "new-3" }])).toThrow();
    expect(() => currentSettlementBatches([initial, saved(prepared({ batchReference: "RUN-2", bankReference: "BANK-LINE-2", requestId: "new-3" }), { id: "duplicate" })])).toThrow(/claim/);
  });
});
