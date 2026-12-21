export const PACKET_FORM_KINDS = ["ACCOUNT_SUMMARY", "PAYMENT_SCHEDULE", "REPORTED_PAYMENT_HISTORY", "LEDGER_HISTORY", "REVERSED_TRANSACTION_HISTORY"] as const;
export type PacketFormKind = typeof PACKET_FORM_KINDS[number];
export const FORM_CATEGORIES = ["Account servicing", "Payments", "Collections", "Contract changes", "Recovery", "Insurance", "Authorizations", "Custom"] as const;
export type FormCategory = typeof FORM_CATEGORIES[number];
export type CatalogForm = { id: string; title: string; category: FormCategory; type: "Report" | "Worksheet" | "Legal / authorization"; common?: boolean; destination: { kind: "packet"; key: PacketFormKind } | { kind: "financial"; sheet: string } | { kind: "account"; view: string; sheet?: string } | { kind: "pending"; reason: string } };

const pending = (id: string, title: string, category: FormCategory, reason = "Approved wording, applicable policy and source data must be verified before this form can be issued."): CatalogForm => ({ id, title, category, type: "Legal / authorization", destination: { kind: "pending", reason } });
export const ACCOUNT_FORM_CATALOG: readonly CatalogForm[] = [
  { id: "account-summary", title: "Account summary", category: "Account servicing", type: "Report", common: true, destination: { kind: "packet", key: "ACCOUNT_SUMMARY" } },
  { id: "ledger", title: "Account ledger history", category: "Account servicing", type: "Report", destination: { kind: "packet", key: "LEDGER_HISTORY" } },
  { id: "schedule", title: "Servicing payment schedule", category: "Account servicing", type: "Report", common: true, destination: { kind: "packet", key: "PAYMENT_SCHEDULE" } },
  { id: "statement", title: "Monthly statement review", category: "Account servicing", type: "Report", common: true, destination: { kind: "financial", sheet: "statement" } },
  { id: "reported-payments", title: "Reported payment history", category: "Payments", type: "Report", common: true, destination: { kind: "packet", key: "REPORTED_PAYMENT_HISTORY" } },
  { id: "reversals", title: "Reversed transaction history", category: "Payments", type: "Report", destination: { kind: "packet", key: "REVERSED_TRANSACTION_HISTORY" } },
  { id: "payment-evidence", title: "Imported payment / receipt evidence", category: "Payments", type: "Report", common: true, destination: { kind: "financial", sheet: "payments" } },
  { id: "payoff", title: "Payoff balance review", category: "Payments", type: "Report", common: true, destination: { kind: "financial", sheet: "payoff" } },
  pending("coupons", "Payment coupons", "Payments", "A verified schedule and approved customer-facing coupon format are required."),
  { id: "promise", title: "Promise to pay", category: "Collections", type: "Worksheet", destination: { kind: "account", view: "promises", sheet: "promise" } },
  { id: "plan", title: "Payment arrangement", category: "Collections", type: "Worksheet", destination: { kind: "account", view: "promises", sheet: "plan" } },
  pending("reminder", "Payment reminder / past-due notice", "Collections"),
  { id: "extension", title: "Due-date change / extension review", category: "Contract changes", type: "Worksheet", destination: { kind: "account", view: "promises", sheet: "extensions" } },
  pending("modification", "Contract modification agreement", "Contract changes"),
  pending("reinstatement", "Reinstatement agreement", "Contract changes"),
  { id: "repo", title: "Repossession correspondence", category: "Recovery", type: "Worksheet", destination: { kind: "account", view: "recovery", sheet: "letters" } },
  pending("default", "Default / right-to-cure notice", "Recovery"),
  pending("repo-authorization", "Repossession authorization", "Recovery"),
  pending("disposition", "Disposition notice", "Recovery"),
  { id: "insurance", title: "Insurance verification / proof", category: "Insurance", type: "Worksheet", destination: { kind: "account", view: "insurance", sheet: "policy" } },
  pending("coverage", "Insurance deficiency / coverage acknowledgment", "Insurance"),
  pending("ach", "ACH / autopay authorization", "Authorizations", "Approved form and payment provider setup are required. No credentials or live payment mandate may be collected here."),
  pending("gps", "GPS disclosure", "Authorizations")
];

export function filterFormCatalog(filters: { search: string; category: string; type: string; common: boolean }) {
  const term = filters.search.trim().toLowerCase();
  return ACCOUNT_FORM_CATALOG.filter(form => (!term || `${form.title} ${form.id} ${form.category}`.toLowerCase().includes(term)) && (!filters.category || form.category === filters.category) && (!filters.type || form.type === filters.type) && (!filters.common || form.common));
}

export function packetBlockReason(form: CatalogForm, hasContract: boolean) {
  if (form.destination.kind !== "packet") return null;
  if (["PAYMENT_SCHEDULE", "LEDGER_HISTORY", "REVERSED_TRANSACTION_HISTORY"].includes(form.destination.key) && !hasContract) return "A local servicing contract is required.";
  return null;
}
