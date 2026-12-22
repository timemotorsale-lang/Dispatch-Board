import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PaymentPostingPanel, PostedPaymentSummary } from "@/features/collections/ui/payment-posting-panel";
import { PAYMENT_TENDERS, postingAmounts, readPaymentPosting, type PaymentPosting } from "@/features/collections/domain/payment-posting";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const posting: PaymentPosting = { transactionId: "txn1", tender: "CREDIT_CARD", amountCents: 50000, date: "2026-12-22", asOf: "2026-12-22", reference: "TEST-1", beforeCents: 40000, afterCents: 0, beforeDueCents: 40000, afterDueCents: 0, split: [{ bucket: "PRINCIPAL", amountCents: 40000 }, { bucket: "UNAPPLIED", amountCents: 10000 }] };
describe("Payment posting acknowledgment", () => {
  it("only offers application of received funds when verified", () => {
    const html = renderToStaticMarkup(<PaymentPostingPanel accountId="account1" ledger={{ readiness: { ready: true, asOf: "2026-12-20" }, canPost: true, postings: [] } as never} receipts={[{ id: "r1", amountCents: 50000, paidDate: "2026-12-22", referenceNumber: "REF-1", received: true, status: "PENDING_CONFIRMATION" }]}/>);
    expect(html).toContain("REF-1");
    expect(html).toContain("Apply payment");
    const blocked = renderToStaticMarkup(<PaymentPostingPanel accountId="account1" ledger={{ readiness: { ready: false }, canPost: true } as never}/>);
    expect(blocked).not.toContain('name="reportedPaymentId"');
  });
  it("reports actual credit, unapplied funds, and print status", () => {
    expect(postingAmounts(posting)).toEqual({ balanceReductionCents: 40000, appliedCents: 40000, unappliedCents: 10000 });
    expect(readPaymentPosting(posting)).toEqual(posting);
    expect(readPaymentPosting({ ...posting, split: [] })).toBeNull();
    const html = renderToStaticMarkup(<PostedPaymentSummary accountId="account1" posting={posting} reversed />);
    expect(html).toContain("Payment reversed"); expect(html).toContain("$400.00"); expect(html).toContain("$100.00");
    expect(html).toContain("Not a settlement receipt"); expect(html).toContain("payment-acknowledgment?transactionId=txn1");
  });
});
