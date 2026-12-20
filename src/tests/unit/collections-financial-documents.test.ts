import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { balanceBlockReasons, receiptBlockReason, statementPeriod, type DocumentTransaction } from "@/features/collections/domain/financial-documents";
import { buildFinancialDocumentPdf } from "@/features/collections/server/financial-document-pdf";

const transaction: DocumentTransaction = { id: "payment", type: "PAYMENT", amountCents: 15000, effectiveDate: "2026-12-02", source: "IMPORT", referenceNumber: "R-123", idempotencyKey: "hist:org:123", reversesTransactionId: null };
const snapshot = { totalBalanceCents: 400000, amountDueCents: 15000, daysPastDue: 0, lateFeesCents: 0 };
const state = { ...snapshot, warnings: [], chargedOffCents: 0, unappliedCents: 0 };
const basis = { snapshot, state, transactions: [transaction], reportDate: "2026-12-20", reportHasErrors: false, contractDate: "2025-12-01", mustBeCurrent: true, today: "2026-12-20" };

describe("staff-only financial document evidence", () => {
  it("uses Chicago business months, supports earlier months, rejects malformed and future periods", () => {
    expect(statementPeriod("2026-12", "2026-12-20")).toEqual({ month: "2026-12", start: "2026-12-01", end: "2026-12-20" });
    expect(statementPeriod("2024-02", "2026-12-20")?.end).toBe("2024-02-29");
    for (const month of ["2027-01", "2026-13", "2026-2", null, "2000-00"]) expect(statementPeriod(month, "2026-12-20")).toBeNull();
  });
  it("requires exact imported payment references with no return or ambiguity", () => {
    expect(receiptBlockReason(transaction, [transaction], "2026-12-20")).toBeNull();
    for (const t of [{ ...transaction, source: "MANUAL" }, { ...transaction, idempotencyKey: "shadow:inferred" }, { ...transaction, referenceNumber: null }, { ...transaction, effectiveDate: "2026-12-25" }]) expect(receiptBlockReason(t, [t], "2026-12-20")).not.toBeNull();
    expect(receiptBlockReason(transaction, [transaction, { ...transaction, id: "second" }], "2026-12-20")).toMatch(/ambiguous/);
    expect(receiptBlockReason(transaction, [transaction, { ...transaction, id: "return", type: "RETURNED_PAYMENT", reversesTransactionId: transaction.id }], "2026-12-20")).toMatch(/reversal/);
  });
  it("requires a matching report, current date and verified transaction evidence for a balance review", () => {
    expect(balanceBlockReasons(basis)).toEqual([]);
    expect(balanceBlockReasons({ ...basis, snapshot: null })).toContain("No matching account snapshot in the selected committed DealerCenter report.");
    expect(balanceBlockReasons({ ...basis, reportDate: "2026-12-19" }).join(" ")).toMatch(/Today's committed/);
    expect(balanceBlockReasons({ ...basis, state: { ...state, totalBalanceCents: state.totalBalanceCents - 10 } }).join(" ")).toMatch(/do not reconcile/);
    expect(balanceBlockReasons({ ...basis, transactions: [{ ...transaction, source: "MANUAL" }] }).join(" ")).toMatch(/unverified/);
    expect(balanceBlockReasons({ ...basis, state: { ...state, warnings: ["Missing schedule"] } }).join(" ")).toMatch(/calculation warnings/);
    expect(balanceBlockReasons({ ...basis, state: { ...state, unappliedCents: 100 } }).join(" ")).toMatch(/unapplied/);
  });
  it("does not fabricate a complete statement when an opening balance lands in that month", () => {
    const opening = { ...transaction, type: "OPENING_BALANCE", idempotencyKey: "open:contract", referenceNumber: null };
    expect(balanceBlockReasons({ ...basis, transactions: [opening] })).toEqual([]);
    expect(balanceBlockReasons({ ...basis, transactions: [opening], periodStart: "2026-12-01" }).join(" ")).toMatch(/opening balance falls inside/);
    expect(balanceBlockReasons({ ...basis, transactions: [opening], periodStart: "2026-12-03" })).toEqual([]);
  });
  it("produces printable PDFs with long, non-ASCII input and multiple pages", async () => {
    const data = { kind: "STATEMENT" as const, title: "Monthly shadow statement review", accountName: "Amina Tést العربية", accountRefs: "Deal 1", externalAccountId: "source-1", asOf: "2026-12-20", generatedAt: "2026-12-20T15:30:00Z", generationId: "evidence-1", lines: Array.from({ length: 100 }, (_, i) => `${i} ${"X".repeat(200)} ${i * 100}`) };
    const bytes = await buildFinancialDocumentPdf(data);
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getTitle()).toContain("INTERNAL STAFF REVIEW");
    expect(pdf.getPageCount()).toBeGreaterThan(1);
  });
});
