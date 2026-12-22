/**
 * Builds the import preview from parsed rows and what's already in the database.
 * Pure function: the server loads the data, this decides new/updated/unchanged/needs review.
 */
import { bucketFor, type Bucket } from "../domain/status";
import type { ParsedRow } from "./parse";

export type ImportRecord = {
  rowNumber: number;
  externalAccountId: string;
  contractDate: string | null;
  dealNumber: string | null;
  buyerName: string;
  vehicleDescription: string | null;
  stockNumber: string | null;
  dmsRepoStatus: string | null;
  dmsAccountStatus: string | null;
  dmsInsuranceStatus: string | null;
  dmsAutopayStatus: string | null;
  dmsCollectorName: string | null;
  dmsLenderType: string | null;
  downCents: number;
  principalCents: number;
  interestCents: number;
  otherCents: number;
  lateCents: number;
  sideNoteCents: number;
  creditCents: number;
  totalBalanceCents: number;
  paymentDueDate: string | null;
  promiseDate: string | null;
  daysPastDue: number;
  paymentAmountCents: number | null;
  amountDueCents: number;
  paymentsRemaining: number | null;
  bucket: Bucket;
};

/** All source fields persisted by the import. Exclude derived bucket and local-only
 * contact, consent, assignment, workflow status, account type and canonical links. */
export const COMPARED_FIELDS = [
  "totalBalanceCents", "amountDueCents", "daysPastDue", "paymentDueDate", "dmsRepoStatus", "dmsAccountStatus", "lateCents", "paymentsRemaining", "promiseDate",
  "contractDate", "dealNumber", "buyerName", "vehicleDescription", "stockNumber", "dmsInsuranceStatus", "dmsAutopayStatus", "dmsCollectorName", "dmsLenderType",
  "downCents", "principalCents", "interestCents", "otherCents", "sideNoteCents", "creditCents", "paymentAmountCents"
] as const satisfies readonly (keyof ImportRecord)[];

export type SourceField = typeof COMPARED_FIELDS[number];

export type ExistingAccount = {
  id: string;
  externalAccountId: string;
  customerId: string | null;
  vehicleId: string | null;
  closed: boolean;
  archived?: boolean;
  missingFromImport?: boolean;
  /** False for local-only accounts without evidence that the source ever listed them. */
  previouslyReported?: boolean;
  sourceSnapshotId?: string | null;
  /** Fresh commit-time concurrency fence, never part of the preview digest. */
  version?: number;
  sourceProjection?: readonly unknown[];
  suggestedCustomerId?: string | null;
  latest: Partial<Pick<ImportRecord, SourceField>> | null;
};

export type RowMatch = { vehicleId: string | null; suggestedCustomerId: string | null; suggestionSource: "VEHICLE" | "NAME" | null };

export type PreviewChange = "NEW" | "UPDATED" | "UNCHANGED";
export type PreviewRow = ImportRecord & {
  change: PreviewChange;
  accountId: string | null;
  needsReview: boolean;
  identityConflict: boolean;
  reviewReasons: string[];
  match: RowMatch;
  changedFields: string[];
};

export type PreviewSummary = {
  totalRows: number;
  created: number;
  updated: number;
  unchanged: number;
  needsReview: number;
  errors: number;
  missing: number;
  totalBalanceCents: number;
  bucketCounts: Record<Bucket, number>;
};

function num(value: unknown) {
  return typeof value === "number" ? value : 0;
}
function textOrNull(value: unknown) {
  return typeof value === "string" && value ? value : null;
}

export function toImportRecord(row: ParsedRow, graceDays: number): ImportRecord {
  const v = row.values;
  const daysPastDue = Math.max(0, num(v.daysPastDue));
  return {
    rowNumber: row.rowNumber,
    externalAccountId: String(v.externalAccountId),
    contractDate: textOrNull(v.contractDate),
    dealNumber: textOrNull(v.dealNumber),
    buyerName: String(v.buyerName ?? ""),
    vehicleDescription: textOrNull(v.vehicleDescription),
    stockNumber: textOrNull(v.stockNumber),
    dmsRepoStatus: textOrNull(v.dmsRepoStatus),
    dmsAccountStatus: textOrNull(v.dmsAccountStatus),
    dmsInsuranceStatus: textOrNull(v.dmsInsuranceStatus),
    dmsAutopayStatus: textOrNull(v.dmsAutopayStatus),
    dmsCollectorName: textOrNull(v.dmsCollectorName),
    // LenderType is stored for reference only; it never sets the account type.
    dmsLenderType: textOrNull(v.dmsLenderType),
    downCents: num(v.downCents),
    principalCents: num(v.principalCents),
    interestCents: num(v.interestCents),
    otherCents: num(v.otherCents),
    lateCents: num(v.lateCents),
    sideNoteCents: num(v.sideNoteCents),
    creditCents: num(v.creditCents),
    totalBalanceCents: num(v.totalBalanceCents),
    paymentDueDate: textOrNull(v.paymentDueDate),
    promiseDate: textOrNull(v.promiseDate),
    daysPastDue,
    paymentAmountCents: typeof v.paymentAmountCents === "number" ? v.paymentAmountCents : null,
    amountDueCents: num(v.amountDueCents),
    paymentsRemaining: typeof v.paymentsRemaining === "number" ? v.paymentsRemaining : null,
    bucket: bucketFor(daysPastDue, graceDays)
  };
}

export function changedSourceFields(record: ImportRecord, existing: ExistingAccount): string[] {
  // Older/synthetic comparisons may not have every persisted value. Don't turn
  // unknown evidence into a false change; the server loads the full source projection.
  const latest = existing.latest;
  const fields: string[] = latest ? COMPARED_FIELDS.filter(field => field in latest && latest[field] !== record[field]) : [];
  if (existing.missingFromImport) fields.push("returnedToSourceReport");
  return fields;
}

/** A reused source account ID must not route a different borrower or deal's
 * balance into an already linked local account. Name formatting alone isn't
 * contradictory evidence. A different current registry vehicle owner is
 * review-only if the source identity is unchanged: ownership can change upon
 * repossession/resale without changing the borrower on the original contract. */
export function hasLinkedIdentityConflict(record: ImportRecord, existing: ExistingAccount | undefined, match: RowMatch): boolean {
  if (!existing || (!existing.customerId && !existing.vehicleId)) return false;
  const latest = existing.latest;
  if (!latest) return false;
  const identityChanged = (["dealNumber", "contractDate", "stockNumber"] as const).some(field => Boolean(latest[field]) && latest[field] !== record[field])
    || Boolean(latest.buyerName && nameKey(latest.buyerName) !== nameKey(record.buyerName));
  return identityChanged || Boolean(existing.vehicleId && match.vehicleId && existing.vehicleId !== match.vehicleId);
}

export function buildPreview(input: {
  records: ImportRecord[];
  existing: ExistingAccount[];
  matches: Map<string, RowMatch>;
  errorCount: number;
}): { rows: PreviewRow[]; missing: ExistingAccount[]; summary: PreviewSummary } {
  const byExternal = new Map(input.existing.map(account => [account.externalAccountId, account]));
  const inFile = new Set(input.records.map(record => record.externalAccountId));
  const bucketCounts: Record<Bucket, number> = { CURRENT: 0, GRACE_1_5: 0, LATE_6_14: 0, D15_30: 0, D31_60: 0, D61_PLUS: 0 };
  const rows = input.records.map((record): PreviewRow => {
    bucketCounts[record.bucket] += 1;
    const existing = byExternal.get(record.externalAccountId);
    const match = input.matches.get(record.externalAccountId) ?? { vehicleId: null, suggestedCustomerId: null, suggestionSource: null };
    const changedFields = existing ? changedSourceFields(record, existing) : [];
    const change: PreviewChange = !existing ? "NEW" : !existing.latest || changedFields.length ? "UPDATED" : "UNCHANGED";
    const vehicleId = existing?.vehicleId ?? match.vehicleId;
    const customerId = existing?.customerId ?? null;
    const identityConflict = hasLinkedIdentityConflict(record, existing, match);
    const reviewReasons = [
      ...(!vehicleId ? [record.stockNumber ? `No vehicle found with stock number ${record.stockNumber}.` : "No stock number in the file."] : []),
      ...(!customerId ? [match.suggestedCustomerId ? "Customer suggested; confirm the link on the account page." : "No customer match yet; link the customer on the account page."] : []),
      ...(existing?.closed ? ["The source lists a locally closed account. Review the discrepancy; the local closure is preserved."] : []),
      ...(existing?.customerId && changedFields.some(field => ["buyerName", "contractDate", "dealNumber"].includes(field)) ? ["Reported customer or deal evidence changed. Verify the existing customer link; it will not be replaced."] : []),
      ...(existing?.customerId && match.suggestionSource === "VEHICLE" && match.suggestedCustomerId !== existing.customerId ? ["The vehicle's reported owner conflicts with the confirmed customer. Review the link; it will not be replaced."] : []),
      ...(existing?.vehicleId && (changedFields.includes("stockNumber") || (match.vehicleId && match.vehicleId !== existing.vehicleId)) ? ["Reported vehicle evidence conflicts with the existing link. Verify the vehicle; the link will not be replaced."] : []),
      ...(identityConflict ? ["Financial confirmation blocked: linked account identity or deal evidence changed. Resolve the discrepancy at the source before importing."] : [])
    ];
    return { ...record, change, accountId: existing?.id ?? null, needsReview: reviewReasons.length > 0, identityConflict, reviewReasons, match, changedFields };
  });
  const missing = input.existing.filter(account => !account.closed && !account.archived && account.previouslyReported !== false && !inFile.has(account.externalAccountId));
  const summary: PreviewSummary = {
    totalRows: rows.length,
    created: rows.filter(row => row.change === "NEW").length,
    updated: rows.filter(row => row.change === "UPDATED").length,
    unchanged: rows.filter(row => row.change === "UNCHANGED").length,
    needsReview: rows.filter(row => row.needsReview).length,
    errors: input.errorCount,
    missing: missing.length,
    totalBalanceCents: rows.reduce((sum, row) => sum + row.totalBalanceCents, 0),
    bucketCounts
  };
  return { rows, missing, summary };
}

/** Compare names like "Last, First" and "First Last" without caring about order or case. */
export function nameKey(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9\s,]/g, " ").replace(/,/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
}
