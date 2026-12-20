/** The account page tabs. Shared by the server page and the client shell (so it must not be a "use client" module). */
export const ACCOUNT_VIEWS = [
  ["overview", "Overview"], ["contact", "Contact and texts"], ["promises", "Promises and payments"], ["insurance", "Insurance"],
  ["recovery", "Starter and repo"], ["ledger", "Ledger"], ["details", "Flags and details"], ["history", "History"]
] as const;
export type AccountView = (typeof ACCOUNT_VIEWS)[number][0];

export const PAYMENT_SHEETS = [["payment", "Record payment"], ["promise", "Add promise"], ["plan", "Payment plans"], ["extensions", "Extensions / fees"]] as const;
export type PaymentSheet = (typeof PAYMENT_SHEETS)[number][0];

export function paymentSheetFrom(value: unknown): PaymentSheet {
  return PAYMENT_SHEETS.find(([key]) => key === value)?.[0] ?? "promise";
}

/** Secondary sheets keep each operation on its own compact page. */
export const SECTION_SHEETS = {
  contact: [["log", "Log contact"], ["message", "Send message"], ["consent", "Consent"], ["contact-history", "Contact history"]],
  insurance: [["policy", "Current policy"], ["proof", "Add proof"], ["missing", "Mark missing"]],
  recovery: [["starter", "Starter"], ["repo", "Repossession"], ["letters", "Letters"], ["skip", "Skip trace"], ["chargeoff", "Charge-off"]],
  ledger: [["contract", "Contract / balance"], ["schedule", "Schedule"], ["entries", "Entries"], ["post", "Record entry"]],
  details: [["details", "Contact details"], ["link", "Customer link"], ["flags", "Flags"], ["account", "Account status / type"]]
} as const;
export type SectionView = keyof typeof SECTION_SHEETS;
export function sectionSheetFrom(view: SectionView, value: unknown): string {
  return SECTION_SHEETS[view].find(([key]) => key === value)?.[0] ?? SECTION_SHEETS[view][0][0];
}
