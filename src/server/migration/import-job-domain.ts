import { parseBusinessDate, chicagoToday } from "@/features/collections/domain/money-dates";
import { resolveActiveAccountsDate } from "@/features/collections/import/report-date";
import { readTable, MAX_IMPORT_BYTES } from "@/features/collections/import/parse";
import { parseSupplemental, SUPPLEMENTAL_HEADERS, SUPPLEMENTAL_TABLE_PROFILE, type SupplementalRow } from "@/features/collections/import/supplemental";
import { parseCustomerDirectory, type DirectoryCustomer } from "@/server/crm-next/customer-directory-import-parser";

export const JOB_PROFILES = ["CRM_DIRECTORY", "SUPPLEMENTARY"] as const;
export type JobProfile = typeof JOB_PROFILES[number];
export const JOB_MAX_ATTEMPTS = 3;
export const JOB_LEASE_MS = 2 * 60 * 1000;
export const JOB_PAYLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const JOB_MAX_PENDING = 20;
export const JOB_MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;
export const JOB_LABELS: Record<JobProfile, string> = { CRM_DIRECTORY: "Customer directory", SUPPLEMENTARY: "Customer / vehicle details" };
export const JOB_DESTINATIONS: Record<JobProfile, string> = { CRM_DIRECTORY: "/crm-next/customers/import", SUPPLEMENTARY: "/collections/import" };
export type JobSummary = { total: number; new?: number; existing?: number; review: number; matched?: number; historical?: number };
export type JobView = { id: string; profileKey: JobProfile; fileName: string; reportDate: string; status: string; summary: JobSummary | null; failureCode: string | null; attempts: number; createdAt: string; stagedAt: string; updatedAt: string; finishedAt: string | null; canRetry: boolean; canCancel: boolean };
export type JobInput = { profileKey: JobProfile; fileName: string; bytes: Uint8Array; asOfDate?: string | null; revalidate?: boolean };
export class MigrationJobError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

// Source workbooks may contain credit/financial information. Only parser-approved
// contact fields, or the seven supplementary identity fields needed to match, are
// staged. Nothing originating from a finance or consent column survives intake.
const identityFields = ["Deal Identifier", "Deal Date", "Account Status", "Signer First Name", "Signer Last Name", "Vehicle Stock Number", "Vehicle VIN"] as const;
type IdentityRow = Pick<SupplementalRow, "rowNumber"> & { values: Pick<SupplementalRow["values"], typeof identityFields[number]> };
export type StagePayload = { profileKey: "CRM_DIRECTORY"; customers: DirectoryCustomer[] } | { profileKey: "SUPPLEMENTARY"; rows: IdentityRow[] };

export function expandIdentityRows(rows: IdentityRow[]): SupplementalRow[] {
  return rows.map(row => ({ rowNumber: row.rowNumber, values: Object.assign(Object.fromEntries(SUPPLEMENTAL_HEADERS.map(h => [h, ""])), row.values) as SupplementalRow["values"], disposition: "REVIEW", accountId: null, reason: "" }));
}

export async function stageReport(input: JobInput): Promise<{ reportDate: string; payload: StagePayload }> {
  if (!input.bytes.length || input.bytes.length > MAX_IMPORT_BYTES || !/\.(csv|xlsx)$/i.test(input.fileName)) throw new MigrationJobError("Choose a nonempty CSV or Excel report up to 10 MB.");
  if (input.profileKey === "CRM_DIRECTORY") {
    const parsed = await parseCustomerDirectory(input.bytes, input.fileName).catch(() => { throw new MigrationJobError("Customer directory layout could not be validated. Use the complete All Customers report or the customer-only CSV/Excel template."); });
    const reportDate = parseBusinessDate(parsed.reportDate);
    if (!reportDate || reportDate > chicagoToday()) throw new MigrationJobError("The customer directory report date is invalid or in the future.");
    return { reportDate, payload: { profileKey: input.profileKey, customers: parsed.customers } };
  }
  const date = resolveActiveAccountsDate(input.fileName, input.asOfDate, chicagoToday());
  if (!date.date) throw new MigrationJobError(date.error ?? "Select the actual report date.");
  try {
    const rows = parseSupplemental(await readTable(input.bytes, input.fileName, SUPPLEMENTAL_TABLE_PROFILE), input.fileName.toLowerCase().endsWith(".csv"));
    return { reportDate: date.date, payload: { profileKey: input.profileKey, rows: rows.map(row => ({ rowNumber: row.rowNumber, values: Object.fromEntries(identityFields.map(key => [key, row.values[key]])) as IdentityRow["values"] })) } };
  } catch {
    throw new MigrationJobError("The supplementary report layout could not be validated. Use the complete customer and vehicle details CSV or Excel report.");
  }
}

export function canRetryJob(job: { status: string; failureCode: string | null; attempts: number; stagedAt: Date }, now: Date) {
  return job.status === "FAILED" && job.failureCode === "TRANSIENT" && job.attempts < JOB_MAX_ATTEMPTS && now.getTime() - job.stagedAt.getTime() < JOB_PAYLOAD_TTL_MS;
}
