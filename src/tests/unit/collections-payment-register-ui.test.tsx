import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PaymentRegisterScreen } from "@/features/collections/ui/payment-register-screen";
import type { PaymentRegisterData } from "@/features/collections/server/payment-register";

const data = {
  query: { from: "2026-12-22", to: "2026-12-22", q: "", tender: "ALL", status: "ALL", page: 1, invalidRange: false },
  mayReview: true, settlementUnavailable: false, total: 2, pageCount: 1,
  totals: { receivedCount: 1, receivedCents: 10000, pendingCount: 1, reviewCount: 0 },
  rows: [
    { id: "r1", accountId: "a1", customer: "Example Buyer", deal: "D1", externalAccountId: "A1", paidDate: "2026-12-22", receivedTime: "13:15", recordedAt: "2026-12-22T19:15:00Z", cashier: "Staff", amountCents: 10000, reportStatus: "PENDING_CONFIRMATION", receiptStatus: "RECEIVED", applicationStatus: "PENDING", settlementStatus: "CASH_CLOSE", tender: "CASH", legacyMethod: "CASH_AT_STORE", receiptNumber: "R-000001", reference: "R-000001", transactionId: null, settlementRange: null },
    { id: "r2", accountId: "a2", customer: "Reported Buyer", deal: "D2", externalAccountId: "A2", paidDate: "2026-12-22", receivedTime: null, recordedAt: "2026-12-22T19:15:00Z", cashier: "Staff", amountCents: 1234, reportStatus: "PENDING_CONFIRMATION", receiptStatus: "REPORTED", applicationStatus: "NOT_APPLICABLE", settlementStatus: "NOT_APPLICABLE", tender: "LEGACY", legacyMethod: "PHONE", receiptNumber: null, reference: null, transactionId: null, settlementRange: null },
  ]
} satisfies PaymentRegisterData;

describe("payment register workspace", () => {
  it("offers only contextual receipt, payment application and close links, discloses scope", () => {
    const html = renderToStaticMarkup(<PaymentRegisterScreen data={data} today="2026-12-22" />);
    expect(html).toContain("1:15 PM CT");
    expect(html).toContain("reportedPaymentId=r1");
    expect(html).not.toContain("reportedPaymentId=r2");
    expect(html).toContain("Apply payment");
    expect(html).toContain("view=receipts");
    expect(html).toContain("Direct ledger postings and standalone payments are separate.");
    expect(html).toContain("Customer report only");
    const collector = renderToStaticMarkup(<PaymentRegisterScreen data={{ ...data, mayReview: false }} today="2026-12-22" />);
    expect(collector).not.toContain("Apply payment");
    expect(collector).not.toContain("view=receipts");
  });
});
