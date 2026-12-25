export type ImportDestination = "FINANCIAL" | "SUPPLEMENTARY" | "CRM";
export type ReceiptCounts = { total: number | null; created: number | null; updated: number | null; unchanged: number | null; matched: number | null; existing: number | null; historical: number | null; review: number | null; errors: number | null; missing: number | null };
export type ImportRecovery = { receiptId: string; destination: ImportDestination; committedAt: string; relationship: "LATER_IMPORT" | "ALREADY_IMPORTED"; reportDate: string | null; counts: ReceiptCounts };
export type MigrationReceipt = { id: string; destination: ImportDestination; fileName: string; reportDate: string | null; createdAt: string; committedAt: string | null; status: string; counts: ReceiptCounts; totalBalanceCents: number | null; recovery: ImportRecovery | null };

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function receiptCounts(values: Partial<ReceiptCounts>): ReceiptCounts {
  return { total: null, created: null, updated: null, unchanged: null, matched: null, existing: null, historical: null, review: null, errors: null, missing: null, ...values };
}
/** CRM's original batch metadata stores US calendar dates, unlike Collections. */
export function normalizeReceiptDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = us ? `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(iso + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

export type ReceiptEvidence = MigrationReceipt & { organizationId: string; fileHash: string };
/** A verified, exact, company-scoped file match. Never match by filename, row count, or date. */
export function recoverImport(attempt: ReceiptEvidence, candidates: ReceiptEvidence[]): ImportRecovery | null {
  if (attempt.status !== "FAILED" || !/^[a-f0-9]{64}$/i.test(attempt.fileHash)) return null;
  const saved = candidates.filter(r => r.organizationId === attempt.organizationId && r.id !== attempt.id && r.status === "COMMITTED" && r.committedAt && r.fileHash === attempt.fileHash)
    .sort((a, b) => b.committedAt!.localeCompare(a.committedAt!))[0];
  if (!saved?.committedAt) return null;
  return { receiptId: saved.id, destination: saved.destination, committedAt: saved.committedAt, relationship: saved.committedAt >= attempt.createdAt ? "LATER_IMPORT" : "ALREADY_IMPORTED", reportDate: saved.reportDate, counts: saved.counts };
}
export const DESTINATION_LABEL: Record<ImportDestination, string> = { FINANCIAL: "Collections", SUPPLEMENTARY: "Supplementary archive", CRM: "CRM" };
