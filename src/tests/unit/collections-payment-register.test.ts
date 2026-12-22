import { describe, expect, it } from "vitest";
import { classifyPaymentReceipt, isCurrentSettlementMatch, parseRegisterQuery, type RegisterLedgerEntry } from "@/features/collections/server/payment-register";
import { dateOnly } from "@/features/collections/domain/money-dates";
import type { PaymentPosting } from "@/features/collections/domain/payment-posting";

const day = "2026-12-22";
const report = { id: "receipt", paidDate: dateOnly(day), amountCents: 50000, status: "PENDING_CONFIRMATION", method: "OTHER", referenceNumber: "EXT-001" };
const intake = { reportedPaymentId: report.id, tender: "CREDIT_CARD", received: true, amountCents: report.amountCents, paidDate: day, receiptNumber: "R-000001", externalReference: "EXT-001" };
const posting: PaymentPosting = { reportedPaymentId: report.id, transactionId: "ledger", tender: "CREDIT_CARD", amountCents: 50000, date: day, asOf: day, reference: "EXT-001", beforeCents: 90000, afterCents: 40000, beforeDueCents: 50000, afterDueCents: 0, split: [{ bucket: "PRINCIPAL", amountCents: 50000 }] };
const entry: RegisterLedgerEntry = { id: "ledger", type: "PAYMENT", amountCents: 50000, effectiveDate: dateOnly(day), referenceNumber: "EXT-001", source: "PROCESSOR" };

describe("payment register evidence", () => {
  it("keeps reports, receipts, application and imported confirmations independent", () => {
    expect(classifyPaymentReceipt(report, [], [])).toMatchObject({ receiptStatus: "REPORTED", applicationStatus: "NOT_APPLICABLE", receiptNumber: null });
    expect(classifyPaymentReceipt(report, [{ ...intake, received: false }], [])).toMatchObject({ receiptStatus: "REPORTED" });
    expect(classifyPaymentReceipt(report, [intake], [])).toMatchObject({ receiptStatus: "RECEIVED", applicationStatus: "PENDING", receiptNumber: "R-000001" });
    expect(classifyPaymentReceipt({ ...report, status: "CONFIRMED_BY_IMPORT" }, [intake], [])).toMatchObject({ receiptStatus: "RECEIVED", applicationStatus: "SOURCE_REVIEW" });
    expect(classifyPaymentReceipt({ ...report, status: "CANCELLED" }, [intake], [])).toMatchObject({ receiptStatus: "VOID", applicationStatus: "NOT_APPLICABLE" });
  });
  it("requires consistent single audit and actual ledger evidence, retains reversals", () => {
    expect(classifyPaymentReceipt(report, [intake], [posting], entry)).toMatchObject({ receiptStatus: "RECEIVED", applicationStatus: "APPLIED" });
    expect(classifyPaymentReceipt(report, [intake], [posting], entry, true)).toMatchObject({ applicationStatus: "REVERSED" });
    expect(classifyPaymentReceipt(report, [intake], [posting], null)).toMatchObject({ applicationStatus: "REVIEW" });
    expect(classifyPaymentReceipt(report, [intake], [], entry)).toMatchObject({ applicationStatus: "REVIEW" });
    expect(classifyPaymentReceipt(report, [intake], [posting], { ...entry, source: "MANUAL" })).toMatchObject({ applicationStatus: "REVIEW" });
    expect(classifyPaymentReceipt(report, [intake], [posting, posting], entry)).toMatchObject({ applicationStatus: "REVIEW" });
    expect(classifyPaymentReceipt(report, [intake, intake], [])).toMatchObject({ receiptStatus: "REVIEW", receiptNumber: null });
    expect(classifyPaymentReceipt(report, [{ ...intake, amountCents: 49999 }], [])).toMatchObject({ receiptStatus: "REVIEW" });
    expect(classifyPaymentReceipt(report, [{ ...intake, externalReference: "WRONG" }], [])).toMatchObject({ receiptStatus: "REVIEW" });
  });
  it("never treats a reversed or corrupt application as a current settlement match", () => {
    expect(isCurrentSettlementMatch("APPLIED", true)).toBe(true);
    for (const status of ["REVERSED", "REVIEW", "PENDING", "SOURCE_REVIEW", "NOT_APPLICABLE"]) expect(isCurrentSettlementMatch(status, true)).toBe(false);
    expect(isCurrentSettlementMatch("APPLIED", false)).toBe(false);
  });
  it("normalizes invalid dates, search, filters and pagination without accepting unbounded ranges", () => {
    expect(parseRegisterQuery({ from: "2026-12-01", to: day, q: "  Smith ", status: "INVALID", tender: "CASH", page: "2" }, day)).toEqual({ from: day, to: day, q: "Smith", status: "ALL", tender: "CASH", page: 2, invalidRange: true });
    expect(parseRegisterQuery({ from: "2026-12-16", to: day, page: "0" }, day)).toMatchObject({ invalidRange: false, page: 1 });
    expect(parseRegisterQuery({ from: "2026-12-23" }, day)).toMatchObject({ invalidRange: true });
  });
});
