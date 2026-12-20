import { parseBusinessDate } from "./money-dates";

export type PacketFacts = {
  currentImportDate: string | null; reconciliationMet: boolean; coveredDays: number; requiredDays: number;
  unreconciled: number; missingProvenance: number; portfolioExceptions: number; priorAccounts: number;
  standaloneAccounts: number; standaloneKnown: number; policyReviewed: number; policyRequired: number;
  frozenThrough: string | null; lastRequiredDate: string | null;
  migrationMatched: number; migrationRequired: number;
};

/** These are preflight checks, not an authority switch or a certification of settlement. */
export function cutoverPacketChecks(f: PacketFacts) {
  const count = (actual: number, required: number) => Number.isSafeInteger(actual) && Number.isSafeInteger(required) && required > 0 && actual === required;
  return [
    { key: "reconciliation", label: "Imported account reconciliation", passed: Boolean(f.currentImportDate && f.reconciliationMet && count(f.coveredDays, f.requiredDays) && f.unreconciled === 0 && f.missingProvenance === 0), detail: `${f.coveredDays}/${f.requiredDays} business dates; ${f.unreconciled} accounts not ready; ${f.missingProvenance} missing provenance`, link: "/collections/cutover-readiness" },
    { key: "portfolio", label: "Separate portfolio coverage", passed: f.portfolioExceptions === 0 && f.priorAccounts === 0 && f.standaloneKnown === f.standaloneAccounts, detail: `${f.portfolioExceptions} exceptions; ${f.priorAccounts} prior/missing accounts; ${f.standaloneKnown}/${f.standaloneAccounts} standalone projections known`, link: "/collections/portfolio" },
    { key: "migration", label: "Historical contract and payment source reviews", passed: count(f.migrationMatched, f.migrationRequired), detail: `${f.migrationMatched}/${f.migrationRequired} matched source reviews through the current imported report date`, link: "/collections/migration-readiness" },
    { key: "policy", label: "Current policy reviews", passed: count(f.policyReviewed, f.policyRequired), detail: `${f.policyReviewed}/${f.policyRequired} recorded under current rules`, link: "/collections/cutover-readiness" },
    { key: "freeze", label: "Historical shadow posting freeze", passed: Boolean(f.frozenThrough && f.lastRequiredDate && f.frozenThrough >= f.lastRequiredDate), detail: `Frozen through ${f.frozenThrough ?? "no date"}; required through ${f.lastRequiredDate ?? "unknown"}`, link: "/collections/period-control" },
  ];
}

export type PacketInput = { action: "CAPTURE" | "WITHDRAW"; expectedId: string | null; fingerprint: string; targetDate: string; backupReference: string; restoreReference: string; overlapReference: string; reason: string };

export function parseCutoverPacketInput(raw: Record<string, unknown>, today: string): PacketInput {
  if (raw.action !== "CAPTURE" && raw.action !== "WITHDRAW") throw new Error("Choose capture or withdraw. This action cannot activate cutover.");
  if (!(raw.expectedId === null || (typeof raw.expectedId === "string" && raw.expectedId.length > 0 && raw.expectedId.length <= 160)) || typeof raw.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(raw.fingerprint)) throw new Error("Reload the current preflight before saving.");
  if (raw.confirmed !== true) throw new Error("Confirm this is an internal planning packet, not financial cutover approval.");
  const reason = typeof raw.reason === "string" ? raw.reason.trim() : "";
  if (reason.length < 5 || reason.length > 1500) throw new Error("Record a planning or withdrawal reason (5–1500 characters).");
  if (raw.action === "WITHDRAW") return { action: raw.action, expectedId: raw.expectedId, fingerprint: raw.fingerprint, targetDate: "", backupReference: "", restoreReference: "", overlapReference: "", reason };
  if (typeof raw.targetDate !== "string" || !raw.targetDate || parseBusinessDate(raw.targetDate) !== raw.targetDate || raw.targetDate < today) throw new Error("Choose a proposed date today or later.");
  const reference = (value: unknown, label: string) => { if (typeof value !== "string" || value.trim().length < 3 || value.trim().length > 250) throw new Error(`Document ${label} (3–250 characters).`); return value.trim(); };
  return { action: raw.action, expectedId: raw.expectedId, fingerprint: raw.fingerprint, targetDate: raw.targetDate, backupReference: reference(raw.backupReference, "backup evidence or plan"), restoreReference: reference(raw.restoreReference, "restore rehearsal evidence or plan"), overlapReference: reference(raw.overlapReference, "staff notice / 30-day overlap plan"), reason };
}

export function packetState(action: PacketInput["action"], saved: string, current: string, latest = true) {
  return action === "WITHDRAW" ? "WITHDRAWN" : !latest ? "SUPERSEDED" : saved === current ? "CURRENT" : "STALE";
}
