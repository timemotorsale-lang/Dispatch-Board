import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PromisesPanel } from "@/features/collections/ui/promises-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const detail = {
  account: { id: "synthetic-account" },
  activeFlags: [], plans: [], openPromises: [],
  reportedPayments: [
    { id: "pending", paidDate: "2026-12-19", amountCents: 15000, method: "ZELLE", status: "PENDING_CONFIRMATION", referenceNumber: "TEST-REF" },
    { id: "confirmed", paidDate: "2026-12-18", amountCents: 20000, method: "IN_PERSON", status: "CONFIRMED_BY_IMPORT" },
  ],
  snapshot: { asOfDate: "2026-12-20", amountDueCents: 10000, totalBalanceCents: 50000, principalCents: 50000, paymentAmountCents: null, paymentDueDate: "2026-12-30", lateCents: 0 },
};

function render(d: typeof detail | Record<string, unknown>, ready = true) {
  return renderToStaticMarkup(<PromisesPanel d={d} ledger={{ readiness: { ready, canVerify: false }, canPost: true, postings: [] } as never} sheet="payment" onSheetChange={() => {}} extensions={null} />);
}

describe("Collections reported payment workspace", () => {
  it("allows receiving before verification while blocking application", () => { const html = render(detail, false); expect(html).toContain("Balance verification required to apply credit"); expect(html).toContain("Record received payment"); expect(html).toContain('name="paymentMethod"'); expect(html).not.toContain('>Apply payment</button>'); });
  it("separates the report form from dated imported balance components, including missing values and ambiguous zero", () => {
    const html = render(detail);
    expect(html).toContain('id="payment-page-payment" aria-labelledby="payment-sheet-payment">');
    expect(html).toContain("Record received payment");
    expect(html).toContain("Apply credit separately to the verified servicing balance.");
    expect(html).toContain("Dec 20, 2026");
    expect(html).toContain("$100.00");
    expect(html).toContain("$500.00");
    expect(html).toContain("$0.00 / not supplied");
    expect(html).toContain("Not available");
    expect(html).toContain("not allocations or amounts due by component");
  });

  it("shows report status and only permits cancellation of eligible reports", () => {
    const html = render(detail);
    expect(html).toContain('aria-label="Recent reported payments"');
    expect(html).toContain("Pending confirmation");
    expect(html).toContain("Confirmed by import");
    expect(html).toContain("shown separately from ledger application");
    expect(html).toContain("TEST-REF");
    expect(html).toContain('id="rp-pending"');
    expect(html).not.toContain('id="rp-confirmed"');
  });

  it("does not present absent financial evidence or reports as zeros", () => {
    const html = render({ ...detail, snapshot: null, reportedPayments: [] }, false);
    expect(html).toContain("No imported financial snapshot is available");
    expect(html).toContain("No reported payments recorded");
    expect(html.split('id="payment-page-payment"')[1]?.split('id="payment-page-extensions"')[0]).not.toContain("$0.00");
  });

  it("warns when the account was missing from the latest import", () => {
    expect(render({ ...detail, account: { ...detail.account, missingFromImportAt: "2026-12-21" } })).toContain("Account missing from latest import");
  });
});
