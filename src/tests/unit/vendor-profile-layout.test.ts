import { describe, expect, it } from "vitest";

import { vendorBillingInitiallyOpen, vendorBillingNeedsAttention } from "@/lib/vendor-profile-layout";
import { normalizeVendorInput, normalizeVendorNoteInput } from "@/server/vendors/vendor-validation";

const vendor = { category: "SOFTWARE_TECHNOLOGY", billingExpandedByDefault: null, workJobs: [], invoiceBatches: [] };

describe("vendor profile layout", () => {
  it("starts relationship-first for ordinary vendors and billing-first for repair or batch vendors", () => {
    expect(vendorBillingInitiallyOpen(vendor)).toBe(false);
    expect(vendorBillingInitiallyOpen({ ...vendor, category: "GLASS_VENDOR" })).toBe(true);
    expect(vendorBillingInitiallyOpen({ ...vendor, invoiceBatches: ["old batch"] })).toBe(true);
  });

  it("honors a saved setting but opens billing for accounting links", () => {
    expect(vendorBillingInitiallyOpen({ ...vendor, billingExpandedByDefault: true })).toBe(true);
    const collapsed = { ...vendor, category: "GLASS_VENDOR", billingExpandedByDefault: false };
    expect(vendorBillingInitiallyOpen(collapsed)).toBe(false);
    expect(vendorBillingInitiallyOpen(collapsed, true)).toBe(true);
  });

  it("distinguishes an automatic reset from an older caller omitting the setting", () => {
    const request = { name: "Test Vendor", category: "SOFTWARE_TECHNOLOGY" };
    expect(normalizeVendorInput(request)).not.toHaveProperty("billingExpandedByDefault");
    for (const value of [null, true, false]) {
      expect(normalizeVendorInput({ ...request, billingExpandedByDefault: value })).toHaveProperty("billingExpandedByDefault", value);
    }
    expect(() => normalizeVendorInput({ ...request, billingExpandedByDefault: "false" })).toThrow("Default billing view");
  });

  it("normalizes communication entries and keeps older note clients compatible", () => {
    expect(normalizeVendorNoteInput({ body: "  Saved comment  " })).toEqual({ body: "Saved comment", kind: "COMMENT" });
    expect(normalizeVendorNoteInput({ body: "Phone discussion", kind: "PHONE" }).kind).toBe("PHONE");
    expect(() => normalizeVendorNoteInput({ body: "Private", kind: "PROTECTED" })).toThrow("Communication type");
  });

  it("signals attention only when financial data calls for action", () => {
    const clear = { payableDueCents: 0, receivableDueCents: 0, draftCount: 0, disputedCount: 0 };
    expect(vendorBillingNeedsAttention(clear, 0)).toBe(false);
    for (const key of Object.keys(clear)) expect(vendorBillingNeedsAttention({ ...clear, [key]: 1 }, 0)).toBe(true);
    expect(vendorBillingNeedsAttention(clear, 1)).toBe(true);
  });
});
