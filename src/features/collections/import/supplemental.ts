import { parseBusinessDate, toYmd } from "../domain/money-dates";
import type { ImportProfile } from "./profiles";
import { MAX_IMPORT_ROWS, normalizeHeader, type RawTable } from "./parse";

export const SUPPLEMENTAL_PROFILE = "SOURCE_CUSTOMER_VEHICLE_DETAILS";
export const SUPPLEMENTAL_HEADERS = ["Deal Identifier", "Deal Date", "Account Status", "Signer First Name", "Signer Last Name", "Vehicle Stock Number", "Vehicle Year", "Vehicle Make", "Vehicle Model", "Vehicle VIN", "Monthly Payment", "Financed Amount", "Term", "Payment Frequency", "Total Balance Amount", "Business Name", "Signer Home Phone", "Cosigner Home Phone", "Signer Street", "Cosigner Street"] as const;
export const SUPPLEMENTAL_TABLE_PROFILE: ImportProfile = {
  key: SUPPLEMENTAL_PROFILE, label: "Active Accounts with Customer Information", matchFields: [],
  fields: SUPPLEMENTAL_HEADERS.map(h => ({ field: h, columns: [h], kind: "text", required: true }))
};
const SIGNATURE_HEADERS = ["Deal Identifier", "Account Status", "Signer First Name", "Signer Last Name", "Vehicle Stock Number"];
// Recognition is deliberately less strict than validation. A damaged supplementary
// export must still go to its own validator rather than the financial import.
export const SUPPLEMENTAL_DETECTION_PROFILE: ImportProfile = {
  ...SUPPLEMENTAL_TABLE_PROFILE,
  fields: SUPPLEMENTAL_TABLE_PROFILE.fields.filter(field => SIGNATURE_HEADERS.includes(field.field))
};
type Header = typeof SUPPLEMENTAL_HEADERS[number];
export type SupplementalRow = { rowNumber: number; values: Record<Header, string>; disposition: "HISTORICAL" | "MATCHED" | "REVIEW"; accountId: string | null; reason: string };
export type MatchAccount = { id: string; dealNumber: string | null; contractDate: Date | null; stockNumberRaw: string | null; buyerNameRaw: string; vin: string | null; vehicle: { vin: string | null } | null; archivedAt: Date | null; closedStatus: string | null; missingFromImportAt: Date | null };
const key = (s: string | null | undefined) => (s ?? "").trim().toUpperCase().replace(/\s+/g, " ");
export function isSupplementalReport(table: RawTable) {
  const headers = new Set(table.headers.map(normalizeHeader));
  return SIGNATURE_HEADERS.every(h => headers.has(normalizeHeader(h)));
}
export function parseSupplemental(table: RawTable, strictWidth = false): SupplementalRow[] {
  if (table.fileErrors?.length) throw new Error("Invalid CSV quoting. Export the report again.");
  if (!table.rows.length || table.rows.length > MAX_IMPORT_ROWS) throw new Error("Upload a nonempty report with no more than 20,000 rows.");
  const headers = table.headers.map(normalizeHeader);
  const positions = SUPPLEMENTAL_HEADERS.map(h => headers.indexOf(normalizeHeader(h)));
  if (positions.some(i => i < 0) || headers.length !== SUPPLEMENTAL_HEADERS.length || new Set(headers).size !== headers.length) throw new Error("Select the complete Active Accounts with Customer Information report with unique column names.");
  return table.rows.map((raw, i) => {
    const rowNumber = table.rowNumbers?.[i] ?? i + 2;
    if (strictWidth && raw.length !== headers.length) throw new Error("Row " + rowNumber + " has an unexpected number of columns.");
    if (raw.length < headers.length && raw.length <= Math.max(...positions.slice(0, 10))) throw new Error("Row " + rowNumber + " is missing required identity columns.");
    if (raw.length > headers.length && raw.slice(headers.length).some(x => String(x ?? "").trim())) throw new Error("Row " + rowNumber + " has unexpected extra cells.");
    const values = Object.fromEntries(SUPPLEMENTAL_HEADERS.map((h, j) => {
      const cell = raw[positions[j]];
      return [h, cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? "").trim()];
    })) as SupplementalRow["values"];
    if (Object.values(values).some(v => v.length > 2000)) throw new Error("Row " + rowNumber + " contains an oversized field.");
    if (!values["Deal Identifier"] || !values["Account Status"]) throw new Error("Row " + rowNumber + " is missing the deal identifier or account status.");
    return { rowNumber, values, disposition: "REVIEW", accountId: null, reason: "" };
  });
}
export function matchSupplemental(rows: SupplementalRow[], accounts: MatchAccount[]): SupplementalRow[] {
  const byStock = new Map<string, MatchAccount[]>();
  for (const account of accounts) {
    const stock = key(account.stockNumberRaw);
    if (stock) byStock.set(stock, [...(byStock.get(stock) ?? []), account]);
  }
  const activeIdentifiers = new Map<string, number>();
  const activeSigners = new Map<string, number>();
  const signerKey = (v: SupplementalRow["values"]) => JSON.stringify([key(v["Vehicle Stock Number"]), key(v["Signer First Name"] + " " + v["Signer Last Name"]), parseBusinessDate(v["Deal Date"])]);
  for (const row of rows) if (key(row.values["Account Status"]) === "ACTIVE") {
    const identifier = key(row.values["Deal Identifier"]);
    activeIdentifiers.set(identifier, (activeIdentifiers.get(identifier) ?? 0) + 1);
    const signature = signerKey(row.values);
    activeSigners.set(signature, (activeSigners.get(signature) ?? 0) + 1);
  }
  const matched = rows.map((row): SupplementalRow => {
    const v = row.values;
    const status = key(v["Account Status"]);
    if (status !== "ACTIVE") return ["CLOSED", "CHARGE OFF", "CANCELLED", "UNWOUND", "SOLD", "CHARGED OFF", "PAID OFF"].includes(status)
      ? { ...row, disposition: "HISTORICAL", accountId: null, reason: "Non-active source record; retained separately" }
      : { ...row, disposition: "REVIEW", accountId: null, reason: "Unrecognized source account status" };
    const stock = key(v["Vehicle Stock Number"]), identifier = key(v["Deal Identifier"]);
    if ((activeIdentifiers.get(identifier) ?? 0) > 1 || (activeSigners.get(signerKey(v)) ?? 0) > 1) return { ...row, disposition: "REVIEW", accountId: null, reason: "Repeated active source identifier" };
    const name = key(v["Signer First Name"] + " " + v["Signer Last Name"]);
    const vin = key(v["Vehicle VIN"]);
    const sourceDate = parseBusinessDate(v["Deal Date"]);
    const candidates = (byStock.get(stock) ?? []).filter(a => {
      if (!name || key(a.buyerNameRaw) !== name) return false;
      const accountDate = toYmd(a.contractDate);
      if ((v["Deal Date"] && !sourceDate) || (sourceDate && accountDate && sourceDate !== accountDate)) return false;
      // This export emits the stock number as Deal Identifier for some deals.
      // That fallback additionally requires the same dated agreement, not just a reused stock/name.
      return identifier === key(a.dealNumber) || (identifier === stock && Boolean(sourceDate && sourceDate === accountDate));
    });
    if (candidates.length !== 1) return { ...row, disposition: "REVIEW", accountId: null, reason: "No unique match by identifier, stock and signer name" };
    const a = candidates[0];
    if (a.archivedAt || a.closedStatus || a.missingFromImportAt || (vin && [a.vin, a.vehicle?.vin].some(x => x && key(x) !== vin))) {
      return { ...row, disposition: "REVIEW", accountId: null, reason: "Account inactive, missing or VIN conflict" };
    }
    return { ...row, disposition: "MATCHED", accountId: a.id, reason: "Identifier, stock and signer corroborated" };
  });
  const counts = new Map<string, number>();
  for (const r of matched) if (r.accountId) counts.set(r.accountId, (counts.get(r.accountId) ?? 0) + 1);
  return matched.map(r => r.accountId && counts.get(r.accountId)! > 1 ? { ...r, disposition: "REVIEW", accountId: null, reason: "Multiple active rows match this account" } : r);
}
export function supplementalSummary(rows: SupplementalRow[]) {
  return { total: rows.length, matched: rows.filter(r => r.disposition === "MATCHED").length, historical: rows.filter(r => r.disposition === "HISTORICAL").length, review: rows.filter(r => r.disposition === "REVIEW").length };
}
