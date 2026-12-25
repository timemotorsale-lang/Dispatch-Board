import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { prepareOpeningSchedule, type StandaloneEntry } from "@/features/collections/domain/contract-opening";
import { prepareStandaloneDocuments, STANDALONE_NOTICE } from "@/features/collections/domain/standalone-documents";
import { buildFinancialDocumentPdf } from "@/features/collections/server/financial-document-pdf";

const today = "2026-12-20";
const { terms, installments, policy } = prepareOpeningSchedule({ calcMethod: "FIXED_PAYMENT", frequency: "MONTHLY", contractDate: "2026-11-01", firstDueDate: "2026-12-01", numberOfPayments: "3", paymentAmount: "100", totalOfPayments: "250" }, today, { weekendRule: "NONE", holidays: [] });
const pay: StandaloneEntry = { id: "p1", type: "PAYMENT", amountCents: 10000, effectiveDate: "2026-11-20", reference: "Pay-1", evidence: "Synthetic receipt", reversesTransactionId: null, postedAt: "2026-11-20T12:00:00Z" };
const ret: StandaloneEntry = { ...pay, id: "r1", type: "RETURNED_PAYMENT", effectiveDate: "2026-12-01", reference: "Return-1", evidence: "Synthetic return evidence", reversesTransactionId: pay.id };
const review = (entries: StandaloneEntry[], month = "2026-12") => prepareStandaloneDocuments(terms, installments, policy, entries, today, month);

describe("standalone financial document evidence", () => {
  it("replays the historical closing and current opening separately, including returns", () => {
    const historical = review([pay, ret], "2026-11");
    expect(historical.statementBalanceCents).toBe(15000);
    expect(historical.statement?.lines.join(" ")).toContain("Calculated amount at origination before recorded payments: $250.00");
    expect(historical.receipts[0].reason).toMatch(/return is recorded/);
    const current = review([pay, ret]);
    expect(current.statementBalanceCents).toBe(25000);
    expect(current.statement?.lines.join(" ")).toContain("Opening calculated amount: $150.00");
    expect(current.receipts[0].document?.kind).toBe("RETURN_EVIDENCE");
    expect(current.receipts[0].document?.lines.join(" ")).toContain("Original payment: 2026-11-20 | Pay-1 | $100.00");
    expect(current.payoff?.lines.join(" ")).toMatch(/Not a binding good-through payoff/);
  });
  it("permits exact reference evidence, even though no receipt or settlement is certified", () => {
    const result = review([pay], "2026-11");
    expect(result.receipts[0].document?.kind).toBe("PAYMENT_EVIDENCE");
    expect(result.receipts[0].document?.lines.join(" ")).toMatch(/not processed, received, settled or returned funds/);
    expect(review([]).payoffBalanceCents).toBe(25000);
    expect(review([], "2026-10").statement).toBeNull();
    expect(() => review([], "2027-01")).toThrow(/earlier review month/);
  });
  it("blocks ambiguous or invalid entries and prevents overpayment from becoming a balance document", () => {
    const duplicate = review([pay, { ...pay, id: "p2", reference: "pay-1" }], "2026-11");
    expect(duplicate.statement).toBeNull();
    expect(duplicate.receipts.every(r => !r.document)).toBe(true);
    expect(review([{ ...ret, amountCents: 9999 }, pay]).payoff).toBeNull();
    expect(review([ret]).payoff).toBeNull();
    expect(review([{ ...pay, amountCents: 30000 }]).payoffReasons.join(" ")).toMatch(/Unapplied funds/);
  });
  it("produces deterministic watermarked PDF bytes for a generation retry", async () => {
    const doc = review([pay], "2026-11").receipts[0].document!;
    const input = { ...doc, accountName: "Synthetic customer", accountRefs: "Synthetic vehicle", externalAccountId: "signed-test", sourceLabel: "Signed agreement reference", notice: STANDALONE_NOTICE, generatedAt: "2026-12-20T12:00:00Z", generationId: "test-id" };
    const one = await buildFinancialDocumentPdf(input), two = await buildFinancialDocumentPdf(input);
    expect(one).toEqual(two);
    const pdf = await PDFDocument.load(one);
    expect(pdf.getTitle()).toMatch(/INTERNAL STAFF REVIEW/);
    expect(pdf.getPageCount()).toBeGreaterThan(0);
  });
});
