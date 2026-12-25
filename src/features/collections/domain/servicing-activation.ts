import { CollectionsError } from "../config/permissions";

export const ACTIVATION_PAGE_SIZE = 16;
export const ACTIVATION_BATCH_LIMIT = 16;
export const ACTIVATION_FILTERS = ["all", "missing-contract", "has-contract", "missing-import", "payment-reports"] as const;
export type ActivationFilter = (typeof ACTIVATION_FILTERS)[number];

export type ActivationAttestation = { accountId: string; basis: string; contractReference: string; balanceReference: string; confirmed: true };
export type ActivationResult = { accountId: string; status: "verified" | "already-verified" | "blocked" | "retry"; message: string };

/** Never infer evidence from selected rows. Check the complete request before any row is changed. */
export function parseActivationBatch(value: unknown): ActivationAttestation[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > ACTIVATION_BATCH_LIMIT) throw new CollectionsError(`Select between 1 and ${ACTIVATION_BATCH_LIMIT} accounts.`);
  const seen = new Set<string>();
  const reference = (raw: unknown) => typeof raw === "string" && raw.trim().length > 0 && raw.trim().length <= 150 ? raw.trim() : null;
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new CollectionsError("Each account requires its own verification.");
    const { accountId, basis, confirmed, contractReference, balanceReference } = item as Record<string, unknown>;
    if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(accountId) || seen.has(accountId)) throw new CollectionsError("Account selection is invalid or duplicated.");
    const contract = reference(contractReference), balance = reference(balanceReference);
    if (typeof basis !== "string" || !/^[a-f0-9]{64}$/.test(basis) || confirmed !== true || !contract || !balance) throw new CollectionsError("Review both evidence references and confirm each selected account.");
    seen.add(accountId);
    return { accountId, basis, contractReference: contract, balanceReference: balance, confirmed: true };
  });
}

/** Batch activation is deliberately conservative. Cases requiring individual management stay in their account workspace. */
export function batchActivationBlock(account: { archivedAt?: Date | null; closedStatus?: string | null; missingFromImportAt?: Date | null; status: string }, liveFlags: readonly string[], standalone = false) {
  if (account.archivedAt || account.closedStatus || ["PAID_OFF", "CLOSED"].includes(account.status)) return "Account is closed or archived.";
  if (standalone) return "Use the standalone contract workflow.";
  if (account.missingFromImportAt) return "Reconcile the missing account against the latest financial report.";
  if (["BANKRUPTCY_FROZEN", "REPOSSESSED", "REPO_REVIEW", "REPO_ASSIGNED"].includes(account.status) || liveFlags.some(flag => ["BANKRUPTCY", "DECEASED", "DISPUTE"].includes(flag))) return "Review the account hold before verification.";
  return null;
}
