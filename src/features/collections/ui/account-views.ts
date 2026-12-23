/** The account page tabs. Shared by the server page and the client shell (so it must not be a "use client" module). */
export const ACCOUNT_VIEWS = [
  ["overview", "Overview"], ["contact", "Contact"], ["promises", "Payments & promises"], ["ledger", "Ledger"],
  ["insurance", "Insurance"], ["recovery", "Recovery"], ["details", "Flags & details"], ["history", "Activity"], ["documents", "Documents"], ["performance", "Performance"]
] as const;
export type AccountView = (typeof ACCOUNT_VIEWS)[number][0];

/** Navigation groups are presentation only; existing deep-link view keys stay stable. */
export const ACCOUNT_GROUPS = [
  { id: "overview", title: "Overview", views: ["overview"] },
  { id: "collections", title: "Collections", views: ["contact", "details"] },
  { id: "payments", title: "Payments", views: ["promises", "ledger"] },
  { id: "protection", title: "Insurance & recovery", views: ["insurance", "recovery"] },
  { id: "documents", title: "Documents", views: ["documents"] },
  { id: "activity", title: "Activity", views: ["history"] },
  { id: "performance", title: "Performance", views: ["performance"] }
] as const satisfies readonly { id: string; title: string; views: readonly AccountView[] }[];

export function accountGroupFor(view: AccountView) {
  return ACCOUNT_GROUPS.find(group => (group.views as readonly AccountView[]).includes(view)) ?? ACCOUNT_GROUPS[0];
}

export const PAYMENT_SHEETS = [["payment", "Record payment"], ["promise", "Add promise"], ["plan", "Payment plans"], ["extensions", "Extensions / fees"]] as const;
export type PaymentSheet = (typeof PAYMENT_SHEETS)[number][0];

export function paymentSheetFrom(value: unknown): PaymentSheet {
  return PAYMENT_SHEETS.find(([key]) => key === value)?.[0] ?? "promise";
}

export const FINANCIAL_DOCUMENT_SHEETS = [["statement", "Monthly statement"], ["payoff", "Payoff review"], ["payments", "Payment evidence"], ["history", "Generated documents"]] as const;
export type FinancialDocumentSheet = (typeof FINANCIAL_DOCUMENT_SHEETS)[number][0];
export function financialDocumentSheetFrom(value: unknown): FinancialDocumentSheet {
  return FINANCIAL_DOCUMENT_SHEETS.find(([key]) => key === value)?.[0] ?? "statement";
}

/** Secondary sheets keep each operation on its own compact page. */
export const SECTION_SHEETS = {
  contact: [["activity", "Account activity"], ["log", "Log contact"], ["message", "Send message"], ["follow-up", "Follow-up"], ["consent", "Consent"], ["contact-history", "Contact history"]],
  insurance: [["policy", "Current policy"], ["proof", "Add proof"], ["missing", "Mark missing"]],
  recovery: [["starter", "Starter"], ["repo", "Repossession"], ["letters", "Letters"], ["skip", "Skip trace"], ["chargeoff", "Charge-off"]],
  ledger: [["contract", "Contract / balance"], ["schedule", "Schedule"], ["entries", "Entries"], ["post", "Record entry"]],
  details: [["details", "Contact details"], ["link", "Customer link"], ["flags", "Flags"], ["account", "Account status / type"]]
} as const;
export type SectionView = keyof typeof SECTION_SHEETS;
export function sectionSheetFrom(view: SectionView, value: unknown): string {
  return SECTION_SHEETS[view].find(([key]) => key === value)?.[0] ?? SECTION_SHEETS[view][0][0];
}

type GuidanceDestination = ({ label: string; view: SectionView; sheet: string } | { label: string; view: "promises"; sheet: PaymentSheet } | { label: string; view: "overview"; anchor: "follow-up" }) & { blockedReason?: string };

/** Review-only navigation. The risk engine still owns recommendation ordering and
 * the existing forms/server checks own every operation. Unknown advice has no shortcut. */
export function guidanceDestination(action: string, context: { callBlocked: boolean; textBlocked: boolean; contactHold: boolean; hasPhone: boolean; frozen: boolean }): GuidanceDestination | null {
  const restrictions = { label: "Review restrictions", view: "details", sheet: "flags", blockedReason: "Contact restrictions are present. Review before contacting anyone." } as const;
  if (context.frozen) return { label: "Review restrictions", view: "details", sheet: "flags" };
  switch (action) {
    case "Call today":
    case "Call the customer":
      return context.callBlocked ? restrictions : context.hasPhone ? { label: "Open contact log", view: "contact", sheet: "log" } : { label: "Review contact details", view: "details", sheet: "details", blockedReason: "No account phone is on file. Review verified contact details first." };
    case "Reply to the customer's text":
      return context.contactHold ? restrictions : context.textBlocked ? { label: "Review message restrictions", view: "contact", sheet: "consent", blockedReason: "Texting is restricted. Review flags and consent before contacting the customer." } : { label: "Open messages", view: "contact", sheet: "message" };
    case "Re-enable the starter":
    case "Review a starter disable": return { label: "Review starter", view: "recovery", sheet: "starter" };
    case "Update the repo case": return { label: "Review recovery case", view: "recovery", sheet: "repo" };
    case "Work the skip-trace checklist": return context.contactHold ? restrictions : { label: "Open checklist", view: "recovery", sheet: "skip" };
    case "Verify the reported payment against source evidence": return { label: "Review payment reports", view: "promises", sheet: "payment" };
    case "Watch for today's promised payment":
    case "Follow up on the promise": return { label: "Review promises", view: "promises", sheet: "promise" };
    case "Review scheduled follow-up":
    case "Review the next follow-up": return { label: "Open follow-up", view: "overview", anchor: "follow-up" };
    case "Review reported insurance status":
    case "Get proof of insurance": return { label: "Review insurance", view: "insurance", sheet: "policy" };
    default: return null;
  }
}
