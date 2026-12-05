import { describe, expect, it } from "vitest";
import { acquisitionGaps, purchaseBillAction, vendorPurchaseHref } from "@/lib/accounting-console/purchases";
import { normalizeBillingLines } from "@/lib/vendor-billing";

describe("purchases", () => {
  it("links directly to the vendor billing workspace without losing the intended bill action", () => {
    expect(vendorPurchaseHref("vendor-1", "review", "bill-2")).toBe("/customers/vendors/vendor-1/billing?purchaseAction=review&billId=bill-2#vendor-billing");
    expect(vendorPurchaseHref("vendor-1", "receive")).toBe("/customers/vendors/vendor-1/billing?purchaseAction=receive#vendor-billing");
  });
  it("keeps legacy lines compatible and validates the new purchase classification", () => {
    const line = { description: "Transport", amount: "250", workJobId: "job-123" };
    expect(normalizeBillingLines([line])).toEqual([{ description: "Transport", amountCents: 25000, workJobId: "job-123" }]);
    expect(normalizeBillingLines([{ ...line, purchaseItem: "towing", purchaseAccount: "1200" }])[0]).toMatchObject({
      purchaseItem: "towing", purchaseAccount: "1200", workJobId: "job-123"
    });
    expect(() => normalizeBillingLines([{ ...line, purchaseItem: "towing" }])).toThrow(/category/);
    expect(() => normalizeBillingLines([{ ...line, purchaseItem: "missing", purchaseAccount: "5100" }])).toThrow(/listed purchase item/);
    expect(() => normalizeBillingLines([{ ...line, purchaseAccount: "2000" }])).toThrow(/listed purchase category/);
  });
  it("never offers a new payment on a settled bill or from a cutoff worklist", () => {
    const bill = { status: "POSTED", balance: 50, paid: true, hasSettlement: true };
    expect(purchaseBillAction(bill, true, false).action).toBe("pay");
    expect(purchaseBillAction(bill, false, false).action).toBe("review");
    expect(purchaseBillAction(bill, true, true).action).toBe("review");
    expect(purchaseBillAction({ ...bill, balance: 0 }, true, false).label).toBe("View payment");
    expect(purchaseBillAction({ ...bill, balance: 0, paid: false }, true, false).label).toBe("View settlement");
  });
  it("requires evidence per stock record without treating an estimate or a duplicate cost as proof", () => {
    expect(acquisitionGaps({ hasSource: false, actualCosts: [], receipt: "EXCEPTION" })).toEqual([
      "Purchase source not linked", "Actual acquisition cost missing", "Receipt exception", "Title not ready"
    ]);
    expect(acquisitionGaps({ hasSource: true, actualCosts: [{ currency: "USD", reference: "sale invoice" }], receipt: "RECEIVED", title: "READY" })).toEqual([]);
    expect(acquisitionGaps({ hasSource: true, actualCosts: [{ currency: "CAD", reference: null }, { currency: "USD", reference: "sale invoice" }], receipt: "RECEIVED", title: "READY" })).toEqual([
      "Review multiple acquisition costs", "Cost evidence reference missing", "Verify non-USD costs in the books"
    ]);
  });
});
