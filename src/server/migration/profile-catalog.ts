import { DEALERCENTER_ACTIVE_ACCOUNTS } from "@/features/collections/import/profiles";
import { HISTORY_CONTRACTS, HISTORY_PAYMENTS } from "@/features/collections/import/history-profiles";
import { SUPPLEMENTAL_TABLE_PROFILE } from "@/features/collections/import/supplemental";
import type { ImportProfile } from "@/features/collections/import/profiles";
import type { MigrationReceipt } from "./receipt-domain";

export type MigrationScope = { collections: boolean; crm: boolean };
type CatalogEntry = {
  key: string;
  label: string;
  destination: string;
  href: string;
  format: string;
  authority: string;
  scope: keyof MigrationScope;
  approval?: boolean;
  fields?: ImportProfile["fields"];
};

const catalog: CatalogEntry[] = [
  { key: "financial", label: "Active accounts", destination: "Collections snapshot", href: "/collections/import", format: "CSV / Excel", authority: "Updates reported balances and aging only after preview and confirmation; does not establish a local servicing contract.", scope: "collections", fields: DEALERCENTER_ACTIVE_ACCOUNTS.fields },
  { key: "supplementary", label: "Accounts with customer and vehicle information", destination: "Supplementary archive", href: "/collections/import", format: "CSV / Excel", authority: "Corroborates existing accounts; historical rows remain separate; never changes balances or aging.", scope: "collections", fields: SUPPLEMENTAL_TABLE_PROFILE.fields },
  { key: "crm", label: "Customer directory (All Customers or standard table)", destination: "CRM customer records", href: "/crm-next/customers/import", format: "Printed .xlsx or customer-only CSV / Excel", authority: "Creates only eligible customer identities after preview; existing or conflicting identities require review. No financial imports.", scope: "crm" },
  { key: "contracts", label: "Contract history", destination: "Migration source review", href: "/collections/migration-readiness", format: "CSV / Excel; column mapping", authority: "Compares terms and schedules against existing internal records. Review does not activate servicing.", scope: "collections", approval: true, fields: HISTORY_CONTRACTS.fields },
  { key: "payments", label: "Payment history", destination: "Migration source review", href: "/collections/migration-readiness", format: "CSV / Excel; column mapping", authority: "Compares source transactions to the internal ledger. No posting from this review.", scope: "collections", approval: true, fields: HISTORY_PAYMENTS.fields },
  { key: "notes", label: "Account note inventory", destination: "Migration source review", href: "/collections/migration-readiness", format: "CSV / Excel; column mapping", authority: "Reviews note references, not imported note content or customer communications.", scope: "collections", approval: true }
];

export function migrationProfiles(scope: MigrationScope, approveMoney: boolean) {
  return catalog.filter(p => scope[p.scope] && (!p.approval || approveMoney));
}

export const RECEIPT_FILTERS = ["ALL", "COMMITTED", "RECOVERED", "FAILED", "OTHER"] as const;
export type ReceiptFilter = typeof RECEIPT_FILTERS[number];
export function receiptOutcome(receipt: MigrationReceipt): Exclude<ReceiptFilter, "ALL"> {
  if (receipt.status === "COMMITTED") return "COMMITTED";
  if (receipt.status === "FAILED") return receipt.recovery ? "RECOVERED" : "FAILED";
  return "OTHER";
}
export function summarizeReceipts(receipts: MigrationReceipt[]) {
  return { total: receipts.length, committed: receipts.filter(r => receiptOutcome(r) === "COMMITTED").length, recovered: receipts.filter(r => receiptOutcome(r) === "RECOVERED").length, failed: receipts.filter(r => receiptOutcome(r) === "FAILED").length, other: receipts.filter(r => receiptOutcome(r) === "OTHER").length };
}
