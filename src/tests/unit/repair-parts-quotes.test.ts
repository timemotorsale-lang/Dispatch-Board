import { describe, expect, it } from "vitest";
import { quotePurchaseNumber, quotePurchaseState, readPartsQuote, readQuotePurchaseDate, readQuoteCheckoutMetadata, readQuoteDemandId, validateQuoteNeed, writeQuoteCheckoutMetadata } from "@/server/repair-parts-quotes/domain";
import type { CompactPartsEntryProgress } from "@/lib/compact-parts-entry";

const quote = { id: "64565a5d-1ec1-4aa2-8b8e-a604ddab7069", part: " Mirror ", partNumber: " abc-123 ", supplier: " Yard ", quantity: "2", price: "19.9", supplierPhone: "(612) 555-0100", supplierContact: "Alex", supplierLink: "https://vendor.example/quote", reference: "In stock" };

describe("parts quote workbook", () => {
  it("keeps vendor details and calculates cents without rounding", () => {
    expect(readPartsQuote(quote)).toMatchObject({ part: "Mirror", partNumber: "ABC-123", supplier: "Yard", quantity: 2, unitPriceCents: 1990, supplierPhone: quote.supplierPhone, supplierContact: "Alex", supplierLink: quote.supplierLink, reference: "In stock" });
    expect(readPartsQuote({ ...quote, supplierPhone: "", partNumber: "", price: "0" })).toMatchObject({ partNumber: null, supplierPhone: null, unitPriceCents: 0 });
  });
  it("rejects unsafe links, invalid money, and quantities that would overflow the purchase total", () => {
    for (const input of [{ supplierLink: "javascript:alert(1)" }, { supplierLink: "https://user:password@example.com" }, { quantity: "1.5" }, { quantity: "99999", price: "99999.99" }, { price: "0.001" }]) {
      expect(() => readPartsQuote({ ...quote, ...input })).toThrow();
    }
  });
  it("requires a real, non-future order date", () => {
    const today = new Date("2026-11-25T22:00:00.000Z");
    expect(readQuotePurchaseDate("2026-11-25", today)).toBe("2026-11-25T00:00:00.000Z");
    for (const date of ["2026-02-30", "2026-11-26", "", null]) expect(() => readQuotePurchaseDate(date, today)).toThrow();
  });
  it("looks up the normalized purchase order reference", () => {
    expect(quotePurchaseNumber(quote.id)).toBe("ENTRY-64565A5D-1EC1-4AA2-8B8E-A604DDAB7069");
  });
  it("does not confuse a quote, pending checkout, approval, or cancellation with a purchase", () => {
    expect(quotePurchaseState(undefined, false)).toBe("Not ordered");
    expect(quotePurchaseState(undefined, true)).toBe("Checkout unfinished");
    expect(quotePurchaseState("DRAFT", true)).toBe("Awaiting approval");
    expect(quotePurchaseState("ISSUED", true)).toBe("Purchase recorded");
    expect(quotePurchaseState("CANCELLED", true)).toBe("Cancelled");
  });
  it("keeps a saved need linked before any purchase and throughout checkpoint recovery", () => {
    const progress: CompactPartsEntryProgress = { submissionId: quote.id, startedAt: "2026-12-01T00:00:00.000Z", steps: {}, input: {
      repairOrderId: "ro-1", locationId: "loc-1", mode: "PURCHASED", description: "Mirror", quantity: 2, demandId: "need-1", partId: "part-1", note: "Confirmed order",
    } };
    expect(readQuoteCheckoutMetadata(writeQuoteCheckoutMetadata("need-1", null))).toEqual({ demandId: "need-1", progress: null });
    expect(readQuoteCheckoutMetadata(writeQuoteCheckoutMetadata("need-1", progress))).toEqual({ demandId: "need-1", progress });
    expect(readQuoteCheckoutMetadata(null)).toEqual({ demandId: null, progress: null });
    const legacyProgress = { ...progress, input: { ...progress.input, demandId: undefined } };
    expect(readQuoteCheckoutMetadata(legacyProgress)).toEqual({ demandId: null, progress: legacyProgress });
    expect(() => readQuoteCheckoutMetadata(writeQuoteCheckoutMetadata("different-need", progress))).toThrow();
    expect(() => readQuoteCheckoutMetadata({ corrupted: true })).toThrow();
  });
  it("rejects nonmatching, closed, depleted and stale saved needs", () => {
    const need = { status: "OPEN", quantityRemaining: 2, part: "Mirror", partStatus: "ACTIVE" };
    expect(() => validateQuoteNeed(need, readPartsQuote(quote))).not.toThrow();
    for (const invalid of [null, { ...need, quantityRemaining: 1 }, { ...need, quantityRemaining: 0 }, { ...need, status: "CANCELLED" }, { ...need, part: "Door" }, { ...need, partStatus: "INACTIVE" }]) {
      expect(() => validateQuoteNeed(invalid, readPartsQuote(quote))).toThrow();
    }
    expect(readQuoteDemandId("need-1")).toBe("need-1");
    expect(readQuoteDemandId(undefined)).toBeNull();
    expect(() => readQuoteDemandId("other/order")).toThrow();
  });
});
