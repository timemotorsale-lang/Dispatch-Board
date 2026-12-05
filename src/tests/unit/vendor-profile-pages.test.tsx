import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { VendorProfilePage } from "@/features/vendors/vendor-profile-page";
import type { VendorProfileReadModel } from "@/server/vendors/vendor-service";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>
}));
vi.mock("@/features/vendors/vendor-billing", () => ({
  VendorBilling: () => <section id="vendor-billing">Billing workspace</section>
}));
vi.mock("@/features/vendors/vendor-invoice-intake", () => ({
  VendorInvoiceIntake: () => <div>Invoice intake</div>
}));

const stamp = "2026-12-04T16:00:00.000Z";
function fixture(category: "SOFTWARE_TECHNOLOGY" | "GLASS_VENDOR"): VendorProfileReadModel {
  return {
    generatedAt: stamp, assignableUsers: [], categoryOptions: [], statusOptions: [],
    permissions: { canCreate: true, canUpdate: true },
    vendor: {
      id: "sample", name: "Sample vendor", vendorNumber: "V-001", category, categoryLabel: category, status: "ACTIVE",
      statusLabel: "Active", warning: false, primaryContactName: null, primaryPhone: null, primaryEmail: null,
      accountReference: null, ownerUser: null, noteCount: 4, linkedRecordCount: 0, updatedAt: stamp,
      billingExpandedByDefault: true, addressSummary: null, websiteOrPortalUrl: null, notes: null, createdAt: stamp,
      createdByUser: null, updatedByUser: null, protectedNoteCount: 0, activities: [], recordLinks: [], documents: [],
      workJobs: [], invoiceBatches: [],
      vendorNotes: [1, 2, 3, 4].map(i => ({ id: String(i), body: "Activity entry " + i, kind: "COMMENT", authorUser: null, createdAt: stamp }))
    }
  };
}

describe("vendor record workspaces", () => {
  it.each(["SOFTWARE_TECHNOLOGY", "GLASS_VENDOR"] as const)("keeps %s overview short even with a legacy open-billing preference", category => {
    const html = renderToStaticMarkup(<VendorProfilePage initialReadModel={fixture(category)} section="overview" />);
    expect(html).toContain("Recent activity");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain("Protected notes");
    expect(html).not.toContain('id="vendor-protected-drawer"');
    expect(html).toContain('href="/customers/vendors/sample/billing"');
    expect(html).toContain("Activity entry 3");
    expect(html).not.toContain("Activity entry 4");
    expect(html).not.toContain('id="vendor-billing"');
    expect(html).not.toContain("Active vendor work batch");
    expect(html).not.toContain('id="vendor-details"');
    expect(html).not.toContain('id="vendor-upload-form"');
  });

  it("keeps billing and the batch tools together on the dedicated workspace", () => {
    const html = renderToStaticMarkup(<VendorProfilePage initialReadModel={fixture("GLASS_VENDOR")} section="billing" />);
    expect(html).toContain('id="vendor-billing"');
    expect(html).toContain("Jobs &amp; invoice batches");
    expect(html).toContain("Back to overview");
    expect(html).not.toContain("Recent activity");
  });
});
