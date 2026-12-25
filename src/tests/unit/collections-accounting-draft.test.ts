import { describe, expect, it } from "vitest";
import { draftComponents, pairedDraft, shadowJournalCsv, validateGlAccounts, type DraftEntry } from "@/features/collections/domain/accounting-draft";

const payment: DraftEntry = {
  id: "tx", accountType: "BHPH", calcMethod: "SIMPLE_INTEREST", source: "CASH_DRAWER", type: "PAYMENT", amountCents: 10000, provenance: true,
  allocations: [{ bucket: "INTEREST", amountCents: 1000 }, { bucket: "PRINCIPAL", amountCents: 5000 }, { bucket: "PRINCIPAL", amountCents: 4000 }]
};

describe("shadow accounting components", () => {
  it("uses recorded allocations, aggregates the same bucket and differentiates treatment by contract and source", () => {
    const { components, blockers } = draftComponents([payment, { ...payment, id: "second", source: "ZELLE" }]);
    expect(blockers).toEqual([]);
    expect(components).toHaveLength(4);
    expect(components[1]).toMatchObject({ key: "BHPH:SIMPLE_INTEREST:CASH_DRAWER:PAYMENT:PAYMENT:PRINCIPAL", amountCents: 9000 });
    expect(components[3].key).not.toBe(components[1].key);
  });
  it("does not invent missing splits, adjustments, or undocumented history", () => {
    const { components, blockers } = draftComponents([
      { ...payment, allocations: [] }, { ...payment, id: "unknown", provenance: false },
      { ...payment, id: "mismatch", amountCents: 10001 }, { ...payment, id: "conversion", type: "OPENING_BALANCE" },
      { ...payment, id: "negative", amountCents: -200, type: "ADJUSTMENT" }
    ]);
    expect(components).toEqual([]); expect(blockers).toHaveLength(5);
  });
  it("uses the corroborated original split for reversals, separately mapping original source and type", () => {
    const original = { id: "old", source: "PROCESSOR", type: "PAYMENT", valid: true, amountCents: payment.amountCents, allocations: payment.allocations };
    const reversal: DraftEntry = { ...payment, type: "RETURNED_PAYMENT", allocations: [], reversal: original };
    const result = draftComponents([reversal]);
    expect(result.components[0]).toMatchObject({ reversedEntryId: "old", key: "BHPH:SIMPLE_INTEREST:CASH_DRAWER:RETURNED_PAYMENT:PROCESSOR/PAYMENT:INTEREST" });
    expect(draftComponents([{ ...reversal, reversal: { ...original, valid: false } }]).blockers).toHaveLength(1);
    expect(draftComponents([{ ...reversal, reversal: { ...original, amountCents: 100 } }]).blockers).toHaveLength(1);
  });
  it("does not turn assessed fees into invented allocations, or map unsupported charge-offs", () => {
    const fee = { ...payment, type: "FEE", allocations: [], amountCents: 500 };
    expect(draftComponents([fee]).components).toMatchObject([{ bucket: "ENTRY", amountCents: 500 }]);
    expect(draftComponents([{ ...fee, type: "CHARGE_OFF" }]).blockers).toHaveLength(1);
    expect(draftComponents([{ ...fee, allocations: [{ bucket: "FEE", amountCents: 500 }] }]).blockers).toHaveLength(1);
  });
  it("requires explicit different safe accounts and reports every uncovered category", () => {
    expect(() => validateGlAccounts("=FORMULA()", "1150")).toThrow();
    expect(() => validateGlAccounts("1000", "1000")).toThrow();
    const accounts = validateGlAccounts("1000", "1150");
    const { components } = draftComponents([payment]);
    const mappings = components.map((c,i) => ({ ...accounts, id: `approval-${i}`, key: c.key, evidence: "Accountant review", effectiveFrom: "2026-12-20" }));
    const partial = pairedDraft(components, [mappings[0]]);
    expect(partial.unmapped).toEqual([components[1].key]);
    const full = pairedDraft(components, mappings);
    expect(full).toMatchObject({ debitCents: 10000, creditCents: 10000, balanced: true, unmapped: [] });
    expect(full.lines).toHaveLength(4);
    const csv = shadowJournalCsv("2026-12-20", "digest", "close", full.lines);
    expect(csv).toContain("SHADOW_REVIEW_ONLY_DO_NOT_POST");
    expect(csv).toContain('"approval-1"');
    expect(csv).not.toContain("Accountant review");
  });
});
