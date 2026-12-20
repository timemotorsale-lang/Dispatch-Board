import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseSourceEvidence, sourceEvidenceTip, type ProvenanceTransaction, type SavedSourceEvidence } from "@/features/collections/domain/ledger-provenance";
import { reconciliationDateCoverage, verifiedReconciliationDates } from "@/features/collections/server/reconciliation-service";
import { collidingNativeReferenceIds, sourceEntryKey } from "@/features/collections/server/source-evidence";
import { SourceEvidenceScreen } from "@/features/collections/ui/source-evidence-screen";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const today = "2026-12-20";
const tx: ProvenanceTransaction = { id: "entry", accountId: "acct", contractId: "contract", type: "PAYMENT", amountCents: 12500, effectiveDate: "2026-12-19", postedAt: `${today}T14:00:00.000Z`, source: "MANUAL", referenceNumber: null, idempotencyKey: null, reversesTransactionId: null };
const input = { state: "DOCUMENTED", sourceType: "DEALERCENTER_TRANSACTION", sourceLocator: "Export 12192026", entryReference: "posted-row-01", sourceAmount: "125.00", sourceDate: tx.effectiveDate, note: "Source row explicitly lists payment.", confirmed: true };
const saved: SavedSourceEvidence = { id: "evidence1", recordedAt: `${today}T15:10:00.000Z`, version: 1, entryKey: sourceEntryKey(tx), transaction: tx, previousEvidenceId: null, reviewerName: "Test manager", reviewerUserId: "manager", document: null, ...parseSourceEvidence(input, tx, today) };

describe("Collection source evidence", () => {
  it("requires actual source type, date, signed amount and acknowledgement", () => {
    expect(parseSourceEvidence(input, tx, today)).toMatchObject({ sourceAmountCents: 12500, sourceDate: tx.effectiveDate, documentId: null });
    for (const amount of ["125.001", "125.01", "12-5", "-125.00", "", "nan"]) expect(() => parseSourceEvidence({ ...input, sourceAmount: amount }, tx, today)).toThrow(/amount/);
    expect(() => parseSourceEvidence({ ...input, sourceDate: today }, tx, today)).toThrow(/date/);
    expect(() => parseSourceEvidence({ ...input, confirmed: "true" }, tx, today)).toThrow(/Confirm/);
    expect(() => parseSourceEvidence({ ...input, sourceType: "SIGNED_CONTRACT_OR_APPROVAL" }, tx, today)).toThrow(/not payment evidence/);
    expect(() => parseSourceEvidence(input, { ...tx, idempotencyKey: "shadow:inferred" }, today)).toThrow(/inferred/);
    expect(() => parseSourceEvidence(input, { ...tx, referenceNumber: "existing" }, today)).toThrow(/already/);
    expect(sourceEntryKey({ ...tx, amountCents: 12501 })).not.toBe(saved.entryKey);
  });
  it("tracks an append-only review chain even when clock order differs; rejects forks", () => {
    const withdraw: SavedSourceEvidence = { ...saved, id: "evidence2", recordedAt: `${today}T15:09:00.000Z`, previousEvidenceId: saved.id, ...parseSourceEvidence({ state: "WITHDRAWN", confirmed: true, note: "Wrong report row." }, tx, today) };
    expect(sourceEvidenceTip([saved, withdraw])).toEqual(withdraw);
    expect(sourceEvidenceTip([withdraw])).toBeNull();
    expect(sourceEvidenceTip([saved, withdraw, { ...withdraw, id: "fork" }])).toBeNull();
  });
  it("invalidates prior readiness when a cited source is withdrawn or replaced", () => {
    const dates = ["2026-10-01", "2026-10-02", "2026-10-03"];
    const imports = [{ date: dates[0], id: "run-1" }, { date: dates[1], id: "run-2" }];
    const proof = { date: dates[0], accounts: 1, matched: 1, differences: 0, matchRatePercent: 100, evidenceVersion: 4, missingProvenance: 0, complete: true, fresh: true, importRunId: "run-1", attachedEvidenceIds: [saved.id] };
    expect(verifiedReconciliationDates(dates, imports, [proof], new Set([saved.id]))).toEqual([dates[0]]);
    expect(verifiedReconciliationDates(dates, imports, [proof], new Set(["replacement"]))).toEqual([]);
    expect(verifiedReconciliationDates(dates, imports, [{ ...proof, attachedEvidenceIds: undefined }])).toEqual([]);
    expect(reconciliationDateCoverage(dates, imports, [proof], new Set([saved.id]))).toEqual([{ date: dates[0], reportPresent: true, status: "verified" }, { date: dates[1], reportPresent: true, status: "unverified" }, { date: dates[2], reportPresent: false, status: "missing" }]);
    const dated = { ...proof, recordedAt: "2026-10-01T20:00:00Z" };
    const later = { effectiveDate: dates[0], recordedAt: "2026-10-04T20:00:00Z" };
    expect(verifiedReconciliationDates(dates, imports, [dated], new Set([saved.id]), { changes: [later], duplicateNativeReferences: false })).toEqual([]);
    expect(verifiedReconciliationDates(dates, imports, [dated], new Set([saved.id]), { changes: [{ ...later, effectiveDate: dates[1] }], duplicateNativeReferences: false })).toEqual([dates[0]]);
    expect(verifiedReconciliationDates(dates, imports, [{ ...dated, ledgerPolicyKey: "old-policy" }], new Set([saved.id]), { changes: [], duplicateNativeReferences: false, ledgerPolicyKey: "current-policy" })).toEqual([]);
    expect(verifiedReconciliationDates(dates, imports, [{ ...dated, evidenceVersion: 3 }], new Set(), { changes: [], duplicateNativeReferences: true })).toEqual([]);
  });
  it("requires a distinct original source for duplicated native references across accounts", () => {
    expect([...collidingNativeReferenceIds([{ id: "1", accountId: "a", referenceNumber: " ABC  123 " }, { id: "2", accountId: "b", referenceNumber: "abc 123" }, { id: "3", accountId: "a", referenceNumber: "distinct" }])]).toEqual(["1", "2"]);
    expect(() => parseSourceEvidence(input, { ...tx, referenceNumber: "existing" }, today, true)).not.toThrow();
  });
  it("shows actual transaction facts and source review, but no inferred-entry action", () => {
    const data = { accountId: null, accountName: null, total: 1, unresolved: 1, show: "NEEDS_EVIDENCE" as const, page: 1, pages: 1, rows: [{ transaction: tx, entryKey: saved.entryKey, account: { id: tx.accountId, buyerNameRaw: "Test customer", externalAccountId: "A123", historical: false }, history: [], latest: null, duplicateNativeReference: false, documented: false, eligible: true, documents: [] }] };
    const html = renderToStaticMarkup(<SourceEvidenceScreen data={data} />);
    expect(html).toContain("Save source review"); expect(html).toContain("$125.00"); expect(html).toContain("does not verify settlement");
    const inferred = renderToStaticMarkup(<SourceEvidenceScreen data={{ ...data, rows: [{ ...data.rows[0], eligible: false, transaction: { ...tx, idempotencyKey: "shadow:old" } }] }} />);
    expect(inferred).toContain("Legacy inferred entry"); expect(inferred).not.toContain("Save source review");
  });
});
