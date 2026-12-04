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

const repairCategories = new Set(["BODY_PAINT_VENDOR", "GLASS_VENDOR", "RECON_REPAIR_VENDOR", "TIRE_VENDOR"]);

export function vendorBillingInitiallyOpen(vendor: {
  billingExpandedByDefault: boolean | null;
  category: string;
  workJobs: readonly unknown[];
  invoiceBatches: readonly unknown[];
}, hasPurchaseIntent = false) {
  if (hasPurchaseIntent) return true;
  return vendor.billingExpandedByDefault ??
    (repairCategories.has(vendor.category) || vendor.workJobs.length > 0 || vendor.invoiceBatches.length > 0);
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
