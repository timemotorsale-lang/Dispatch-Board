export const vendorNoteLabels = {
  COMMENT: "Internal comment",
  EMAIL: "Email",
  PHONE: "Phone call",
  MEETING: "Meeting",
  OTHER: "Other communication"
} as const;

export type VendorNoteKind = keyof typeof vendorNoteLabels;

export function isVendorNoteKind(value: unknown): value is VendorNoteKind {
  return typeof value === "string" && Object.hasOwn(vendorNoteLabels, value);
}

export function vendorBillingNeedsAttention(summary: {
  payableDueCents: number;
  receivableDueCents: number;
  draftCount: number;
  disputedCount: number;
}, missingRecurringCount: number) {
  return summary.payableDueCents > 0 || summary.receivableDueCents > 0 ||
    summary.draftCount > 0 || summary.disputedCount > 0 || missingRecurringCount > 0;
}

export const vendorSections = ["overview", "activity", "documents", "details", "billing"] as const;
export type VendorSection = typeof vendorSections[number];

export function isVendorSection(value: string): value is VendorSection {
  return (vendorSections as readonly string[]).includes(value);
}

export function vendorSectionHref(vendorId: string, section: VendorSection = "overview") {
  const base = "/customers/vendors/" + encodeURIComponent(vendorId);
  return section === "overview" ? base : base + "/" + section;
}
