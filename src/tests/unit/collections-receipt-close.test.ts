import { describe, expect, it } from "vitest";
import { summarizeReceiptDay, receiptCloseOutcome, RECEIPT_TENDERS, parseReceiptObservations } from "@/features/collections/domain/receipt-close";
const row = { id: "a", amountCents: 50000, tender: "CASH", receiptStatus: "RECEIVED", applicationStatus: "PENDING" } as const;
const observed = RECEIPT_TENDERS.map(tender => ({ tender, amountCents: tender === "CASH" ? 50000 : 0 }));
describe("receipt reconciliation", () => {
  it("counts receipts once and separates reported, voided and pending partial allocation", () => {
    const day = summarizeReceiptDay([row, { ...row, id: "b", receiptStatus: "REPORTED", applicationStatus: "NOT_APPLICABLE" }, { ...row, id: "c", receiptStatus: "VOID" }]);
    expect(day).toMatchObject({ grossCents: 50000, pendingCents: 50000, receivedCount: 1, reportedCount: 1, voidCount: 1 });
    expect(receiptCloseOutcome(day, observed, false).status).toBe("PENDING_ACKNOWLEDGMENT");
    expect(receiptCloseOutcome(day, observed, true).status).toBe("RECONCILED");
    const applied = summarizeReceiptDay([{ ...row, applicationStatus: "APPLIED", unappliedCents: 1000 }]);
    expect(applied).toMatchObject({ grossCents: 50000, pendingCents: 1000 });
    expect(receiptCloseOutcome(applied, observed.map(o => ({ ...o, amountCents: 0 })), true).status).toBe("DIFFERENCES");
    expect(receiptCloseOutcome(summarizeReceiptDay([{ ...row, applicationStatus: "REVIEW" }]), observed, true).status).toBe("EVIDENCE_REVIEW");
    expect(summarizeReceiptDay([{ ...row, receiptStatus: "REPORTED", applicationStatus: "REVIEW" }])).toMatchObject({ grossCents: 0, reviewCount: 1 });
  });
  it("requires exact tender coverage and cents", () => {
    const input = RECEIPT_TENDERS.map(tender => ({ tender, amount: tender === "CASH" ? "500.00" : "" }));
    expect(parseReceiptObservations(input, true)).toEqual(observed);
    expect(() => parseReceiptObservations(input, false)).toThrow();
    expect(() => parseReceiptObservations(input.map(r => ({ ...r, amount: "1.001" })), true)).toThrow();
    expect(() => parseReceiptObservations([...input.slice(1), input[1]], true)).toThrow();
  });
});
