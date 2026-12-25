import { describe, expect, it } from "vitest";
import { prepareOpeningSchedule, type StandaloneEntry } from "@/features/collections/domain/contract-opening";
import { pairedDraft } from "@/features/collections/domain/accounting-draft";
import { standaloneDraftEntries, standaloneComponents, standaloneJournalCsv } from "@/features/collections/domain/standalone-accounting";
import type { StandaloneTender } from "@/features/collections/domain/standalone-close";

const contractInput = { frequency: "MONTHLY", contractDate: "2026-01-01", firstDueDate: "2026-02-01", numberOfPayments: "12", paymentAmount: "100", totalOfPayments: "1200" };
const contract = { ...prepareOpeningSchedule({ ...contractInput, calcMethod: "FIXED_PAYMENT" }, "2026-12-20", { weekendRule: "NONE", holidays: [] }), accountType: "LEASE_TO_OWN" as const };
const payment = (id: string, effectiveDate: string, amountCents = 10000): StandaloneEntry => ({ id, effectiveDate, type: "PAYMENT", amountCents, evidence: "Actual source evidence", reference: `ref-${id}`, reversesTransactionId: null, postedAt: `${effectiveDate}T15:00:00.000Z` });
const p1 = payment("first", "2026-02-01"), p2 = payment("second", "2026-03-01");
const ret = { ...payment("return", "2026-03-05"), type: "RETURNED_PAYMENT", reversesTransactionId: p1.id } as const;
const tenders = new Map<string, StandaloneTender>([[p1.id, "CHECK"], [p2.id, "CASH"], [ret.id, "PROCESSOR"]]);

describe("standalone shadow accounting", () => {
  it("replays the original payment on its own date even when later returned", () => {
    const result = standaloneDraftEntries(contract, [p1, p2, ret], [p1.id], tenders, p1.effectiveDate);
    expect(result.blockers).toEqual([]);
    expect(result.entries[0]).toMatchObject({ source: "STANDALONE_CHECK", allocations: [{ bucket: "INSTALLMENT", amountCents: 10000, installmentNumber: 1 }] });
    const split = standaloneComponents(result.entries);
    expect(split.blockers).toEqual([]);
    expect(split.components[0].key).toContain("STANDALONE_CHECK");
  });
  it("builds an exact return only with matched original and return tender evidence", () => {
    const result = standaloneDraftEntries(contract, [p1, p2, ret], [ret.id], tenders, ret.effectiveDate);
    expect(result.blockers).toEqual([]);
    expect(result.entries[0].reversal).toMatchObject({ id: p1.id, source: "STANDALONE_CHECK", amountCents: 10000, allocations: [{ bucket: "INSTALLMENT", amountCents: 10000 }] });
    expect(standaloneComponents(result.entries).components[0].key).toContain("STANDALONE_PROCESSOR:RETURNED_PAYMENT:STANDALONE_CHECK/PAYMENT");
    expect(standaloneDraftEntries(contract, [p1, p2, ret], [ret.id], new Map([[ret.id, "CHECK"]]), ret.effectiveDate).blockers[0].reason).toContain("original payment");
  });
  it("blocks an inverse return if another payment's interest and principal allocations would change", () => {
    const simple = { ...prepareOpeningSchedule({ ...contractInput, paymentAmount: "90", calcMethod: "SIMPLE_INTEREST", amountFinanced: "1000", apr: "15" }, "2026-12-20", { weekendRule: "NONE", holidays: [] }), accountType: "BHPH" as const };
    const result = standaloneDraftEntries(simple, [p1, p2, ret], [ret.id], tenders, ret.effectiveDate);
    expect(result.entries).toEqual([]);
    expect(result.blockers[0].reason).toContain("redistributes");
  });
  it("does not infer allocations for ambiguous, malformed or oversized signed history", () => {
    const duplicate = { ...p2, reference: ` ${p1.reference.toUpperCase()} ` };
    expect(standaloneDraftEntries(contract, [p1, duplicate], [duplicate.id], tenders, p2.effectiveDate).blockers[0].reason).toContain("duplicated");
    expect(standaloneDraftEntries(contract, [ret], [ret.id], tenders, ret.effectiveDate).blockers[0].reason).toContain("return");
    expect(standaloneDraftEntries(contract, [p1, { ...p2, postedAt: "malformed" }], [p1.id], tenders, p1.effectiveDate).blockers).toHaveLength(1);
    expect(standaloneDraftEntries(contract, Array.from({length:1001}, (_, i) => payment(`i${i}`, p1.effectiveDate)), ["i1"], tenders, p1.effectiveDate).blockers[0].reason).toContain("capacity");
    const batched = Array.from({ length: 200 }, (_, i) => payment(`batch${i}`, p1.effectiveDate));
    expect(standaloneDraftEntries(contract, batched, batched.map(e => e.id), tenders, p1.effectiveDate).blockers[0].reason).toContain("capacity");
    expect(standaloneDraftEntries(contract, [p1], [p2.id], tenders, p1.effectiveDate).blockers[0].reason).toContain("current daily register");
  });
  it("requires exact mapped pairs and explicitly labels separate internal-only CSV", () => {
    const { components } = standaloneComponents(standaloneDraftEntries(contract, [p1], [p1.id], tenders, p1.effectiveDate).entries);
    expect(pairedDraft(components, []).unmapped).toHaveLength(1);
    const journal = pairedDraft(components, components.map(c => ({ id: "approved", key: c.key, debit: "1000", credit: "1150", effectiveFrom: p1.effectiveDate, evidence: "Accountant approval" })));
    expect(journal).toMatchObject({ balanced: true, debitCents: 10000, creditCents: 10000, unmapped: [] });
    const csv = standaloneJournalCsv(p1.effectiveDate, "token", "review", journal.lines, new Map([[p1.id, " =formula"]]));
    expect(csv).toContain("STANDALONE_SHADOW_REVIEW_ONLY_DO_NOT_POST_OR_COMBINE");
    expect(csv).toContain("' =formula");
    expect(csv).not.toContain("Accountant approval");
    expect(() => standaloneJournalCsv(p1.effectiveDate, "token", "review", journal.lines, new Map())).toThrow("no partial journal");
  });
});
