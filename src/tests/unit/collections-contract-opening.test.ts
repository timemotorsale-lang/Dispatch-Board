import { describe, expect, it } from "vitest";
import { contractReferenceKey, prepareOpeningSchedule, prepareStandaloneEntry, matchStandaloneHistory, type StandaloneEntry } from "@/features/collections/domain/contract-opening";
import { replayLedger } from "@/features/collections/domain/ledger";

const fixed = { calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: "2026-12-01", firstDueDate: "2027-01-01", numberOfPayments: "3", paymentAmount: "100.00", totalOfPayments: "250.01" };
const policy = { weekendRule: "NONE" as const, holidays: [] };
const today = "2026-12-20";
const p = { id: "p1", type: "PAYMENT", amountCents: 10000, effectiveDate: "2026-12-10", reference: "DC-payment-100", evidence: "Observed receipt 100", reversesTransactionId: null, postedAt: "2026-12-10T02:00:00Z" } as const satisfies StandaloneEntry;
const r = { ...p, id: "r1", type: "RETURNED_PAYMENT", effectiveDate: "2026-12-11", reference: "DC-return-100", reversesTransactionId: "p1" } as const satisfies StandaloneEntry;
const imported = [
  { id: "a", type: "PAYMENT", amountCents: 10000, effectiveDate: p.effectiveDate, referenceNumber: p.reference, source: "IMPORT", idempotencyKey: "hist:tenant:payment", reversesTransactionId: null },
  { id: "b", type: "RETURNED_PAYMENT", amountCents: 10000, effectiveDate: r.effectiveDate, referenceNumber: r.reference, source: "IMPORT", idempotencyKey: "hist:tenant:return", reversesTransactionId: "a" }
];

describe("standalone signed openings", () => {
  it("requires signed totals and preserves exact final amount and optional term status", () => {
    const s = prepareOpeningSchedule(fixed, today, policy);
    expect(s.installments.map(i => i.amountCents)).toEqual([10000, 10000, 5001]);
    expect(s.terms.documented.amountFinanced).toBe(false);
    expect(s.terms.totalOfPaymentsCents).toBe(25001);
    expect(() => prepareOpeningSchedule({ ...fixed, totalOfPayments: "" }, today, policy)).toThrow(/signed total/);
    expect(() => prepareOpeningSchedule({ ...fixed, paymentAmount: "100.001" }, today, policy)).toThrow(/decimal/);
    expect(() => prepareOpeningSchedule({ ...fixed, totalOfPayments: "199.99" }, today, policy)).toThrow(/too small/);
    expect(contractReferenceKey(" Ab  123 ")).toBe("AB 123");
  });
  it("rejects future contract dates and due dates before the agreement", () => {
    expect(() => prepareOpeningSchedule({ ...fixed, contractDate: "2027-01-01" }, today, policy)).toThrow(/future/);
    expect(() => prepareOpeningSchedule({ ...fixed, firstDueDate: "2026-11-01" }, today, policy)).toThrow(/before/);
    expect(() => prepareOpeningSchedule({ ...fixed, numberOfPayments: "2.2" }, today, policy)).toThrow(/number of payments/);
  });
  it("uses the existing simple-interest engine and rejects unsupported interest scenarios", () => {
    const zeroRate = prepareOpeningSchedule({ ...fixed, calcMethod: "SIMPLE_INTEREST", amountFinanced: "250.01", apr: "0" }, today, policy);
    expect(zeroRate.terms.aprBasisPoints).toBe(0);
    expect(zeroRate.installments.at(-1)?.amountCents).toBe(5001);
    expect(() => prepareOpeningSchedule({ ...fixed, calcMethod: "SIMPLE_INTEREST", amountFinanced: "100000", paymentAmount: "1", apr: "100" }, today, policy)).toThrow(/safely represented/);
  });
  it("validates actual payment/return dates, derives whole-return amount, and replays history", () => {
    expect(prepareStandaloneEntry({ action: "PAYMENT", amount: "100", effectiveDate: p.effectiveDate, reference: p.reference, evidence: p.evidence }, fixed.contractDate, today, [])).toMatchObject({ amountCents: 10000, type: "PAYMENT" });
    expect(prepareStandaloneEntry({ action: "RETURN", targetId: p.id, amount: "1", effectiveDate: r.effectiveDate, reference: r.reference, evidence: r.evidence }, fixed.contractDate, today, [p])).toMatchObject({ amountCents: 10000, type: "RETURNED_PAYMENT", reversesTransactionId: p.id });
    expect(() => prepareStandaloneEntry({ action: "PAYMENT", amount: "1", effectiveDate: "2027-01-01", reference: "TX", evidence: "Receipt seen" }, fixed.contractDate, today, [])).toThrow(/actual evidence date/);
    const schedule = prepareOpeningSchedule(fixed, today, policy);
    expect(replayLedger(schedule.terms, schedule.installments, [p], today, schedule.policy.allocationOrder).totalBalanceCents).toBe(15001);
    expect(replayLedger(schedule.terms, schedule.installments, [p, r], today, schedule.policy.allocationOrder).totalBalanceCents).toBe(25001);
  });
  it("matches exact unique imported references, amounts, dates and return targets only", () => {
    expect(matchStandaloneHistory([r, p], imported)).toEqual({ p1: "a", r1: "b" });
    expect(matchStandaloneHistory([p, r], [imported[0], { ...imported[1], reversesTransactionId: "x" }])).toBeNull();
    expect(matchStandaloneHistory([p], [{ ...imported[0], amountCents: 9999 }])).toBeNull();
    expect(matchStandaloneHistory([p], [{ ...imported[0], source: "MANUAL" }])).toBeNull();
    expect(matchStandaloneHistory([p], [...imported, { ...imported[0], id: "duplicate" }])).toBeNull();
    expect(matchStandaloneHistory([p], [...imported, { ...imported[0], id: "case-duplicate", referenceNumber: p.reference.toLowerCase() }])).toBeNull();
    expect(matchStandaloneHistory([p], [...imported, { ...imported[0], id: "balance", type: "OPENING_BALANCE" }])).toBeNull();
    expect(matchStandaloneHistory([p], [])).toBeNull();
  });
});
