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
