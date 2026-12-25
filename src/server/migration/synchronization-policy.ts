import type { MigrationScope } from "./profile-catalog";
import { normalizeReceiptDate, type ImportDestination, type MigrationReceipt } from "./receipt-domain";

/** The existing workflows own these fields; this is a read-only description of
 * their boundaries during parallel operation, not a configurable write policy.
 * Do not use receipt observations as permission checks or ledger instructions. */
export type SynchronizationOwnershipRow = {
  key: string;
  label: string;
  authority: string;
  allowed: string;
  blocked: string;
  href: string;
  linkLabel: string;
};
export type SynchronizationRecoveryRow = {
  key: string;
  label: string;
  trigger: string;
  action: string;
  href: string;
  linkLabel: string;
};
type AccessRule = { scope: keyof MigrationScope; approval?: boolean };

const ownershipRows: (SynchronizationOwnershipRow & AccessRule)[] = [
  { key: "reported-balance", label: "Reported balances, amount due and aging", authority: "Latest confirmed complete Active Accounts report", allowed: "Preview against the current snapshot and confirm changes; retain dated evidence even for unchanged rows.", blocked: "Older or incomplete financial reports, duplicate file commits, implicit account closure, payment posting or substituting source amounts for the servicing ledger.", href: "/collections/import", linkLabel: "Preview account report", scope: "collections" },
  { key: "identity", label: "Existing customer and vehicle identities", authority: "Canonical Customer and Vehicle records and verified account relationships", allowed: "Review deal, stock and corroborated identity evidence; confirm eligible existing links in the identity review.", blocked: "Name-only linking, automatic duplicate merges, replacing verified relationships or treating source suggestions as consent.", href: "/collections/reconciliation/customers", linkLabel: "Review identities", scope: "collections" },
  { key: "supplementary", label: "Supplementary customer and vehicle data", authority: "Archived source evidence; operational records retain authority", allowed: "Retain matched, historical and unmatched source rows for authorized review.", blocked: "Automatic replacement of verified contact or vehicle data, balances, aging, links or consent.", href: "/collections/import#supplementary-import", linkLabel: "Review supplementary data", scope: "collections" },
  { key: "crm", label: "CRM directory identities and contact information", authority: "Canonical CRM record; verified operational contact updates", allowed: "Preview and create eligible new identities; review ambiguous or existing identities separately.", blocked: "Overwriting existing identities or contact information from a directory batch, duplicate merge, contact consent or financial activity.", href: "/crm-next/customers/import", linkLabel: "Review customer directory", scope: "crm" },
  { key: "consent", label: "Contact permissions and operational activity", authority: "Existing documented consent, account activity and staff workflow", allowed: "Maintain verified permissions and local activity separately; a reported promise may be tracked as source evidence under the existing import safeguards.", blocked: "Inferring consent from a phone number or imported identity, overwriting local staff notes, or sending a message solely because a record was imported.", href: "/collections/servicing", linkLabel: "Open servicing", scope: "collections" },
  { key: "assignment", label: "Staff assignments, approvals and recovery decisions", authority: "Existing console roles, assignments and approved workflow state", allowed: "Authorized managers assign staff and review operational exceptions; imported status is evidence.", blocked: "Replacing a verified staff assignment, approving recovery action or closing an account based only on a source report.", href: "/collections/ownership", linkLabel: "Review work ownership", scope: "collections" },
  { key: "terms", label: "Contract terms and payment schedule", authority: "Approved servicing contract and versioned schedule", allowed: "Compare source terms, document evidence and use the existing authorized contract workflow for adjustments.", blocked: "An import activating a servicing contract, changing terms without approval or backdating a change to hide a discrepancy.", href: "/collections/migration-readiness", linkLabel: "Compare source history", scope: "collections", approval: true },
  { key: "ledger", label: "Payment, fee, principal and reversal transactions", authority: "Existing servicing ledger and its authorized posting and reversal controls", allowed: "Compare source payment references and the internal ledger; use an authorized corrective entry or reversal with original transaction reference, where applicable, and reason.", blocked: "Inferring payments from balance changes, duplicate posting, deleting or editing posted history, or automatically transferring financial authority.", href: "/collections/reconciliation?sheet=provenance", linkLabel: "Review financial evidence", scope: "collections", approval: true },
];

const recoveryRows: (SynchronizationRecoveryRow & AccessRule)[] = [
  { key: "receipt-review", label: "Incorrect or failed financial report", trigger: "Validation failed, incomplete report or outdated preview", action: "Inspect the existing receipt, preserve original evidence and preview a corrected complete report. Never force a stale or partial financial snapshot to commit.", href: "/collections/import", linkLabel: "Review account imports", scope: "collections" },
  { key: "supplemental-review", label: "Incorrect supplementary evidence", trigger: "Unmatched, conflicting or historical source rows", action: "Review the archived report and account identity evidence; preserve historical rows. Cancel an open preview if the matches changed and upload the original verified file again.", href: "/collections/import#supplementary-import", linkLabel: "Review supplementary imports", scope: "collections" },
  { key: "crm-review", label: "Customer identity conflict", trigger: "Existing, duplicate or ambiguous customer records", action: "Use the Exception Resolution Center to review corroborating evidence. An exact committed file can establish import recovery; it does not authorize a customer merge.", href: "/administration/data-migration/exceptions", linkLabel: "Review exceptions", scope: "crm" },
  { key: "identity-review", label: "Account identity conflict", trigger: "A proposed link disagrees with verified account or vehicle evidence", action: "Review candidates and confirm only a corroborated existing identity using the reconciliation workflow. Leave unresolved links unchanged.", href: "/collections/reconciliation/customers", linkLabel: "Compare identities", scope: "collections" },
  { key: "background", label: "Recoverable validation failure", trigger: "A background validation job failed or expired", action: "Use the existing job monitor to retry eligible transient failures. Expired payloads require a fresh upload; validation never commits the import.", href: "/administration/data-migration/jobs", linkLabel: "Open job monitor", scope: "collections" },
  { key: "background-crm", label: "Recoverable validation failure", trigger: "A background validation job failed or expired", action: "Use the existing job monitor to retry eligible transient failures. Expired payloads require a fresh upload; validation never commits the import.", href: "/administration/data-migration/jobs", linkLabel: "Open job monitor", scope: "crm" },
  { key: "financial-correction", label: "Incorrect financial posting", trigger: "Verified mismatch in the servicing ledger or an incorrect payment transaction", action: "Confirm the source reference and original entry. Open the account ledger and use its existing reason, approval, idempotency, reversal and posting-period checks for the appropriate corrective transaction. Do not delete postings, rewrite receipt totals, or post from this center.", href: "/collections/servicing", linkLabel: "Find account ledger", scope: "collections", approval: true },
  { key: "cutover-review", label: "Cutover evidence changed", trigger: "Financial discrepancies, incomplete prior report coverage or revised servicing policy", action: "Review updated reconciliation and policy evidence. Preserve history and record a new signed-off review through the existing readiness workflow; no automatic unlock or cutover.", href: "/collections/cutover-readiness", linkLabel: "Review readiness", scope: "collections", approval: true },
];

/** Call only with scope resolved by the existing authorized import receipt
 * adapter. Money actions require both Collections scope and approval rights. */
export function synchronizationPolicy(scope: MigrationScope, approveMoney: boolean): { ownership: SynchronizationOwnershipRow[]; recovery: SynchronizationRecoveryRow[] } {
  const allowed = (r: AccessRule) => scope[r.scope] && (!r.approval || (scope.collections && approveMoney));
  return {
    ownership: ownershipRows.filter(allowed).map(({ key, label, authority, allowed, blocked, href, linkLabel }) => ({ key, label, authority, allowed, blocked, href, linkLabel })),
    recovery: recoveryRows.filter(r => allowed(r) && !(r.key === "background-crm" && scope.collections)).map(({ key, label, trigger, action, href, linkLabel }) => ({ key, label, trigger, action, href, linkLabel })),
  };
}

export type SynchronizationConflictKind = "UNRESOLVED_FAILURE" | "EXACT_FILE_RECOVERY" | "STALE_PREVIEW" | "SAME_DATE_REVIEW" | "MISSING_ACCOUNTS" | "REVIEW_ROWS" | "ROW_ERRORS";
export type SynchronizationConflict = {
  key: string;
  receiptId: string;
  destination: ImportDestination;
  fileName: string;
  kind: SynchronizationConflictKind;
  severity: "BLOCKING" | "REVIEW" | "INFO";
  current: boolean;
  message: string;
  href: string;
  linkLabel: string;
};

export function synchronizationReceiptHref(destination: ImportDestination, id: string) {
  const safe = encodeURIComponent(id);
  if (destination === "CRM") return `/crm-next/customers/import?receipt=${safe}#receipt-${safe}`;
  if (destination === "SUPPLEMENTARY") return `/collections/import?supplementary=${safe}#supplementary-import`;
  return `/collections/import?receipt=${safe}#financial-receipt`;
}

function reportOrder(a: MigrationReceipt, b: MigrationReceipt) {
  return (normalizeReceiptDate(b.reportDate) ?? "").localeCompare(normalizeReceiptDate(a.reportDate) ?? "") ||
    (b.committedAt ?? "").localeCompare(a.committedAt ?? "") || b.id.localeCompare(a.id);
}

/** Read-only observations of the authorized recent receipt window. A failed
 * attempt is unresolved unless the upstream adapter proves exact-file recovery.
 * Historical counts are not evidence that a present-day conflict is open; date
 * equality is not file identity, and no aggregate comparison infers payments. */
export function synchronizationConflicts(receipts: readonly MigrationReceipt[]): SynchronizationConflict[] {
  const committed = receipts.filter(r => r.status === "COMMITTED" && r.committedAt).sort(reportOrder);
  const latest = new Map<ImportDestination, MigrationReceipt>();
  for (const r of committed) if (!latest.has(r.destination)) latest.set(r.destination, r);
  const findings: SynchronizationConflict[] = [];
  const add = (r: MigrationReceipt, kind: SynchronizationConflictKind, severity: SynchronizationConflict["severity"], current: boolean, message: string, href = synchronizationReceiptHref(r.destination, r.id), linkLabel = "Open receipt") => findings.push({ key: `${r.destination}:${r.id}:${kind}`, receiptId: r.id, fileName: r.fileName, destination: r.destination, kind, severity, current, message, href, linkLabel });

  for (const r of receipts) {
    const saved = latest.get(r.destination);
    const date = normalizeReceiptDate(r.reportDate), savedDate = normalizeReceiptDate(saved?.reportDate);
    const isLatest = saved?.id === r.id;
    if (r.status === "FAILED") {
      if (r.recovery) {
        add(r, "EXACT_FILE_RECOVERY", "INFO", false, "The original attempt failed; the receipt adapter verified a committed copy of the exact source file in an authorized destination. Original evidence remains available.", synchronizationReceiptHref(r.recovery.destination, r.recovery.receiptId), "Open verified receipt");
      } else {
        add(r, "UNRESOLVED_FAILURE", "REVIEW", true, "This attempt failed and exact-file recovery has not been verified. Review the original issues; do not assume the records were imported.");
      }
      continue;
    }
    if (r.status === "PREVIEW" && r.destination !== "CRM" && savedDate && date) {
      if (date < savedDate) add(r, "STALE_PREVIEW", "BLOCKING", true, `The latest confirmed report is dated ${savedDate}. Cancel this outdated preview and use a current verified report.`);
      else if (date === savedDate) add(r, "SAME_DATE_REVIEW", "REVIEW", true, "A report for this date is already committed. A corrected full report may be legitimate; compare the preview and confirm intentionally. A matching date or filename does not prove a duplicate.");
    }

    if (r.status !== "PREVIEW" && r.status !== "COMMITTED") continue;
    const current = r.status === "PREVIEW" || isLatest;
    const historical = current ? "" : " Historical receipt; these counts are not proof of a currently open issue.";
    if (r.destination === "FINANCIAL" && r.counts.missing !== null && r.counts.missing > 0) add(r, "MISSING_ACCOUNTS", current ? "REVIEW" : "INFO", current, `${r.counts.missing} active account(s) were absent from this financial report. Verify closure or status separately; omission does not authorize closure.${historical}`);
    if (r.counts.review !== null && r.counts.review > 0) add(r, "REVIEW_ROWS", current ? "REVIEW" : "INFO", current, `${r.counts.review} row(s) required review when this receipt was calculated. Use the authorized review workflow; this count is not the number of currently open exceptions.${historical}`);
    if (r.counts.errors !== null && r.counts.errors > 0) add(r, "ROW_ERRORS", current && r.status === "PREVIEW" && r.destination === "FINANCIAL" ? "BLOCKING" : current ? "REVIEW" : "INFO", current, `${r.counts.errors} row error(s) were recorded. Resolve the source issues before confirmation; preserve the original receipt.${historical}`);
  }
  return findings.sort((a, b) => Number(b.current) - Number(a.current) || ({ BLOCKING: 0, REVIEW: 1, INFO: 2 }[a.severity] - { BLOCKING: 0, REVIEW: 1, INFO: 2 }[b.severity]) || a.key.localeCompare(b.key));
}
