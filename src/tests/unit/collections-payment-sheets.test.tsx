import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PAYMENT_SHEETS, paymentSheetFrom, type PaymentSheet } from "@/features/collections/ui/account-views";
import { PromisesPanel } from "@/features/collections/ui/promises-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const detail = { account: { id: "test-account" }, activeFlags: [], openPromises: [{ id: "p1", amountCents: 50000, date: "2026-12-20", source: "MANUAL", planId: null }], plans: [], reportedPayments: [] };

function render(sheet: PaymentSheet, frozen = false) {
  return renderToStaticMarkup(<PromisesPanel d={{ ...detail, activeFlags: frozen ? [{ type: "BANKRUPTCY" }] : [] }} sheet={sheet} onSheetChange={() => {}} extensions={<p>Extension request form</p>} />);
}

describe("Collections payment workbook", () => {
  it.each(PAYMENT_SHEETS.map(([key]) => key))("exposes only the %s sheet and checks tab accessibility", sheet => {
    const html = render(sheet);
    for (const [key] of PAYMENT_SHEETS) {
      expect(html).toContain(`id="payment-sheet-${key}" role="tab" aria-selected="${key === sheet}" aria-controls="payment-page-${key}" tabindex="${key === sheet ? 0 : -1}"`);
      expect(html).toContain(`id="payment-page-${key}" aria-labelledby="payment-sheet-${key}"${key === sheet ? ">" : ' hidden=""'}`);
    }
    expect(html).toContain("This does not charge the customer, allocate money or post to the official ledger.");
  });

  it("preserves existing promise cancellation and financial freeze behavior", () => {
    const normal = render("promise");
    expect(normal).toContain("$500.00");
    expect(normal).toContain("Save promise");
    expect(normal).toContain("Save plan");
    expect(normal).toContain("<summary>Cancel promise</summary>");
    const frozen = render("plan", true);
    expect(frozen).not.toContain("Save promise");
    expect(frozen).not.toContain("Save plan");
    expect(frozen).toContain("Save reported payment");
    expect(frozen).toContain("Bankruptcy freeze");
  });

  it("validates deep-link sheet keys and falls back to the promise sheet", () => {
    expect(paymentSheetFrom("extensions")).toBe("extensions");
    expect(paymentSheetFrom(undefined)).toBe("promise");
    expect(paymentSheetFrom("unknown")).toBe("promise");
  });
});
