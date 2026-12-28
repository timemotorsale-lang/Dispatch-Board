import { vendorSectionHref } from "@/lib/vendor-profile-layout";
import { vendorOffsetCodes } from "./vendor-postings";

export const purchaseCategories = {
  "1200": "Vehicle inventory", "1300": "Fleet and equipment", "5000": "Cost of vehicles sold",
  "5100": "Repair and parts", "5900": "Operating expense",
} as const satisfies Record<typeof vendorOffsetCodes.PAYABLE[number], string>;
export type PurchaseCategory = keyof typeof purchaseCategories;
export const purchaseItems: ReadonlyArray<{ id: string; label: string; account: PurchaseCategory; vehicleWork: boolean }> = [
  { id: "towing", label: "Towing / transport", account: "5100", vehicleWork: true },
  { id: "detailing", label: "Detailing", account: "5100", vehicleWork: true },
  { id: "repair", label: "Outside repair labor", account: "5100", vehicleWork: true },
  { id: "parts", label: "Vehicle parts", account: "5100", vehicleWork: true },
  { id: "shop-supplies", label: "Shop supplies", account: "5900", vehicleWork: false },
  { id: "utilities", label: "Utilities", account: "5900", vehicleWork: false },
  { id: "subscription", label: "Software subscription", account: "5900", vehicleWork: false },
];

export const billFilters = ["WORK", "REVIEW", "UNPAID", "OVERDUE", "PAID", "ALL"] as const;
export type BillFilter = typeof billFilters[number];
export const vendorPurchaseActions = ["receive", "review", "post", "pay", "payments", "batch"] as const;
export type VendorPurchaseIntent = { action: typeof vendorPurchaseActions[number]; billId?: string; reconWorkId?: string };
export function vendorPurchaseHref(vendorId: string, action: VendorPurchaseIntent["action"], billId?: string, reconWorkId?: string) {
  const params = new URLSearchParams({ purchaseAction: action });
  if (billId) params.set("billId", billId);
  if (reconWorkId) params.set("reconWorkId", reconWorkId);
  return vendorSectionHref(vendorId, "billing") + "?" + params + "#vendor-billing";
}
export type PurchaseBill = {
  id: string; vendorId: string; vendor: string; vendorArchived: boolean; number: string; title: string; issue: string; due: string;
  status: string; cents: number; balance: number | null; uncategorized: boolean; missingWork: boolean; paid: boolean; hasSettlement: boolean;
};

export function purchaseBillAction(bill: Pick<PurchaseBill, "status" | "balance" | "hasSettlement" | "paid">, canManage: boolean, historical: boolean) {
  if (!historical && bill.status === "POSTED" && (bill.balance ?? 0) > 0 && canManage) return { action: "pay", label: "Record payment" } as const;
  if (bill.balance === 0 && bill.hasSettlement) return { action: "payments", label: bill.paid ? "View payment" : "View settlement" } as const;
  return { action: "review", label: bill.status === "DRAFT" || bill.status === "DISPUTED" ? "Review bill" : "View bill" } as const;
}

export function acquisitionGaps(input: {
  hasSource: boolean; actualCosts: { currency: string; reference: string | null }[]; receipt?: string; title?: string;
}) {
  return [
    ...(!input.hasSource ? ["Purchase source not linked"] : []),
    ...(!input.actualCosts.length ? ["Actual acquisition cost missing"] : input.actualCosts.length > 1 ? ["Review multiple acquisition costs"] : []),
    ...(input.actualCosts.some(cost => !cost.reference?.trim()) ? ["Cost evidence reference missing"] : []),
    ...(input.actualCosts.some(cost => cost.currency !== "USD") ? ["Verify non-USD costs in the books"] : []),
    ...(input.receipt !== "RECEIVED" ? [input.receipt === "EXCEPTION" ? "Receipt exception" : "Receipt not verified"] : []),
    ...(input.title !== "READY" ? ["Title not ready"] : []),
  ];
}
