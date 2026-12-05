import { describe, expect, it } from "vitest";

import { isVendorSection, vendorBillingNeedsAttention, vendorSectionHref } from "@/lib/vendor-profile-layout";
import { normalizeVendorInput, normalizeVendorNoteInput } from "@/server/vendors/vendor-validation";

describe("vendor profile layout", () => {
  it("separates overview from dedicated vendor workspaces", () => {
    expect(vendorSectionHref("vendor-1")).toBe("/customers/vendors/vendor-1");
    expect(vendorSectionHref("vendor-1", "billing")).toBe("/customers/vendors/vendor-1/billing");
    expect(vendorSectionHref("vendor-1", "documents")).toBe("/customers/vendors/vendor-1/documents");
    expect(vendorSectionHref("vendor A/B", "activity")).toBe("/customers/vendors/vendor%20A%2FB/activity");
    expect(isVendorSection("details")).toBe(true);
    expect(isVendorSection("other")).toBe(false);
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
