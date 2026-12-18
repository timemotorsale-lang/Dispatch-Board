import type { CrmWorkPathId } from "./crm-next-work-paths";

export const CRM_DEALERSHIP_WORK_CATEGORIES = [
  { id: "retail-sale", label: "Retail sale / purchase", path: "sales-deal", summary: "Shopping, working numbers, deal creation, or sold/lost decision." },
  { id: "lease-to-own", label: "Lease-to-own", path: "sales-deal", summary: "Open the lease-to-own deal desk for this customer." },
  { id: "bhph", label: "Buy here, pay here (BHPH)", path: "sales-deal", summary: "Open the BHPH deal desk for this customer." },
  { id: "finance", label: "Dealer financing", path: "sales-deal", summary: "Open dealer financing for this customer." },
  { id: "outside-finance-one-pay", label: "Outside financing", path: "sales-deal", summary: "Open the outside-financing deal desk." },
  { id: "wholesale", label: "Wholesale", path: "sales-deal", summary: "Open the wholesale deal desk." },
  { id: "daily-rental", label: "Rental", path: "sales-deal", summary: "Start the rental workflow for this customer." },
  { id: "vehicle-loaner", label: "Vehicle loaner", path: "sales-deal", summary: "Start a courtesy loaner with its checkout and return controls." },
  { id: "warranty", label: "Warranty", path: "general-issue", summary: "Record the concern for review. This does not approve coverage." },
  { id: "claim", label: "Insurance claim", path: "general-issue", summary: "Open claim intake to confirm the vehicle and claim details." },
  { id: "lead-follow-up", label: "Lead follow-up", path: "customer-follow-up", summary: "Follow up with a lead, prospect, or previous conversation." },
  { id: "appointment-follow-up", label: "Appointment follow-up", path: "customer-follow-up", summary: "Confirm, reschedule, or follow through after an appointment." },
  { id: "vehicle-delivery", label: "Vehicle delivery / transport", path: "delivery-transport", summary: "Transporter, pickup, drop-off, delivery promise, or handoff close-out." },
  { id: "service-repair", label: "Service / repair", path: "service-repair", summary: "Repair order, service visit, diagnosis, approval, or vehicle-ready update." },
  { id: "title-registration", label: "Title / registration", path: "title-document", summary: "Title, lien, registration, plates, paperwork, or document blocker." },
  { id: "finance-payment", label: "Finance / payment", path: "finance-payment", summary: "Deposit, down payment, collections, promise-to-pay, or lender issue." },
  { id: "document-upload", label: "Document / proof collection", path: "title-document", summary: "Collect ID, insurance, proof, signed form, or other required document." },
  { id: "customer-issue", label: "Customer issue / complaint", path: "general-issue", summary: "Complaint, support case, blocker, or customer concern needing resolution." },
  { id: "vendor-partner", label: "Vendor / partner", path: "vendor-partner", summary: "Tow company, warranty company, transporter, auction, or outside party work." },
  { id: "ownership-support", label: "Ownership support", path: "customer-follow-up", summary: "Post-sale ownership help, customer care, or continuity follow-up." },
  { id: "general-work", label: "General work / other", path: "general-issue", summary: "Use when the customer or vendor needs help but no specific category fits." }
] as const satisfies Array<{ id: string; label: string; path: CrmWorkPathId; summary: string }>;

export type CrmWorkCategoryId = typeof CRM_DEALERSHIP_WORK_CATEGORIES[number]["id"];

export function normalizeCrmWorkCategoryId(value: string | null | undefined): CrmWorkCategoryId | null {
  return CRM_DEALERSHIP_WORK_CATEGORIES.some((category) => category.id === value) ? value as CrmWorkCategoryId : null;
}

const newDealPaths = ["lease-to-own", "bhph", "finance", "outside-finance-one-pay", "wholesale", "daily-rental", "vehicle-loaner"] as const;
export const categoryRequiresDeals = (category: CrmWorkCategoryId) => newDealPaths.some(path => path === category);
export function customerCategoryDestination(category: CrmWorkCategoryId, customerId: string, dealsEnabled: boolean) {
  if (categoryRequiresDeals(category)) {
    return dealsEnabled ? `/crm-next/deals/start?${new URLSearchParams({ customerId, pathway: category, fromCustomer: "1" })}` : null;
  }
  if (category === "warranty" || category === "claim") return customerReturnHref(category, customerId);
  return null;
}

export function customerReturnHref(kind: "repair" | "warranty" | "claim", customerId: string, vehicleId?: string) {
  const returnTo = afterSaleCustomerHref(customerId);
  const subject = { customerId, ...(vehicleId ? { vehicleId } : {}) };
  if (kind === "repair") return `/vehicles/repair-orders?${new URLSearchParams({ ...subject, intakeSource: "WALK_IN", fromAfterSale: "1", returnTo })}`;
  if (kind === "claim") return `/vehicles/claims-desk?${new URLSearchParams(subject)}#start-claim-intake`;
  return `/crm-next/actions/new-case?${new URLSearchParams({ ...subject, intent: "warranty" })}`;
}

export const AFTER_SALE_ACTIONS = {
  "add-note": { label: "Add internal note", detail: "Save a staff-only comment to the customer timeline." },
  "new-task": { label: "Create follow-up task", detail: "Give yourself a next step and due date in the staff task queue." },
  "new-case": { label: "Open support case", detail: "Track a complaint, title or plate issue, or another concern through resolution." },
} as const;

export type AfterSaleAction = keyof typeof AFTER_SALE_ACTIONS;
export type AfterSaleAccess = { repair: boolean; warranty: boolean; claim: boolean; note?: boolean; task?: boolean; case?: boolean };

export function afterSaleActionHref(action: AfterSaleAction, customerId: string) {
  return "/crm-next/actions/" + action + "?" + new URLSearchParams({ customerId, from: "after-sale" });
}

export function afterSaleActionId(value: string): AfterSaleAction | undefined {
  return Object.hasOwn(AFTER_SALE_ACTIONS, value) ? value as AfterSaleAction : undefined;
}

export function afterSaleCustomerHref(customerId: string) {
  return "/crm-next/customers/" + encodeURIComponent(customerId) + "#previous-sale";
}

export type ActiveCustomerAccountType = "LEASE_TO_OWN" | "BHPH" | "UNVERIFIED";
export const activeAccountLabels: Record<ActiveCustomerAccountType, string> = {
  LEASE_TO_OWN: "Active lease-to-own account",
  BHPH: "Active BHPH account",
  UNVERIFIED: "Active account · type not verified",
};
