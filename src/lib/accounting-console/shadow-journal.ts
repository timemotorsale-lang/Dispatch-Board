import type { ShadowReportRow } from "./shadow-reports";
import type { VendorPostingSource } from "./vendor-postings";
import type { ShadowPeriods } from "./shadow-periods";

export const shadowAccounts = {
  "1000": "Cash and bank", "1100": "Accounts receivable", "1150": "Loans receivable",
  "1200": "Vehicle inventory", "1300": "Fleet and equipment", "2000": "Accounts payable",
  "2050": "Credit cards payable", "2100": "Customer deposits", "2200": "Taxes payable",
  "2300": "Loans payable", "3000": "Equity", "4000": "Vehicle sales",
  "4100": "Service revenue", "4200": "Rental revenue", "4300": "Lease revenue",
  "4400": "Other revenue", "5000": "Cost of vehicles sold", "5100": "Repair and parts expense",
  "5200": "Payment processor fees", "5900": "Operating expense"
} as const;
export type ShadowCode = keyof typeof shadowAccounts;
export type ShadowLine = { code: ShadowCode; side: "DEBIT" | "CREDIT"; cents: number };
export type ShadowEntry = {
  id: string; postingDate: string; description: string; reference: string; status: "DRAFT" | "POSTED" | "DISCARDED";
  createdBy: string; resolvedBy: string | null; resolvedAt: string | null; reversalOfId: string | null; reversedById: string | null; reversedOn: string | null;
  lines: ShadowLine[]; routine?: boolean; vendorSource?: { vendorId: string; documentId: string };
};
export type ShadowView = {
  periods: ShadowPeriods;
  vendorQueue: { sources: VendorPostingSource[]; hasMore: boolean };
  asOf: string; today: string; capturedAt: string; entries: ShadowEntry[]; hasMore: boolean; drafts: number;
  trial: ShadowReportRow[];
};
export function isShadowCode(value: unknown): value is ShadowCode {
  return typeof value === "string" && Object.hasOwn(shadowAccounts, value);
}
export function validShadowLines(lines: ShadowLine[]) {
  if (lines.length < 2 || lines.length > 40 || new Set(lines.map(line => line.code)).size < 2) return false;
  let sum = 0;
  for (const line of lines) {
    if (!isShadowCode(line.code) || !["DEBIT", "CREDIT"].includes(line.side) ||
      !Number.isSafeInteger(line.cents) || line.cents < 1 || line.cents > 2_147_483_647) return false;
    sum += line.side === "DEBIT" ? line.cents : -line.cents;
  }
  return sum === 0;
}
export function reverseShadowLines(lines: ShadowLine[]): ShadowLine[] {
  return lines.map(line => ({ ...line, side: line.side === "DEBIT" ? "CREDIT" : "DEBIT" }));
}
