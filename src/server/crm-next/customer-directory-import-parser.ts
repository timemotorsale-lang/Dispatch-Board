import ExcelJS from "exceljs";
import { readTable, type RawTable } from "@/features/collections/import/parse";
import { chicagoToday, parseBusinessDate } from "@/features/collections/domain/money-dates";

export type DirectoryCustomer = { row: number; name: string; phone: string | null; homePhone: string | null; email: string | null };
export type DirectoryDecision = DirectoryCustomer & { result: "NEW" | "EXISTING" | "REVIEW"; reason: string };
export type DirectoryExisting = { displayName: string; phoneNumber: string | null; email: string | null; contactPoints: { type: string; normalizedValue: string }[] };
export const DIRECTORY_MAX_BYTES = 10 * 1024 * 1024;
const MAX_CUSTOMERS = 10_000;
const nameKey = (v: string) => v.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
function phoneKey(value: string | null) {
  const v = (value ?? "").trim().replace(/^H:\s*/i, "");
  if (!/^[+\d().\s-]+$/.test(v)) return null;
  const digits = v.replace(/\D/g, "");
  if (digits.length === 10 && !/^0+$/.test(digits)) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}
function emailKey(v: string | null) {
  const s = (v ?? "").trim().toLowerCase();
  return s.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

/** Deliberately allowlisted interchange format for other CRM exports. No financial or consent columns. */
function parseTabularDirectory(table: RawTable) {
  const aliases: Record<string, string> = { "customer name": "name", "full name": "name", name: "name", phone: "phone", "mobile phone": "phone", "cell phone": "phone", "home phone": "home", email: "email", "e-mail": "email", "report date": "date" };
  const labels = table.headers.map(h => { const key = h.replace(/^\uFEFF/, "").trim().toLowerCase(); return Object.hasOwn(aliases, key) ? aliases[key] : undefined; });
  if (table.fileErrors?.length || labels.some(h => !h) || new Set(labels).size !== labels.length || !labels.includes("name") || !labels.includes("date") || !labels.some(h => h !== undefined && ["phone", "home", "email"].includes(h))) throw new Error("Use a customer-only table with Customer Name, Report Date and Phone, Home Phone or Email. Remove unrelated columns and duplicate headers.");
  if (!table.rows.length || table.rows.length > MAX_CUSTOMERS) throw new Error("Choose a customer directory with 1–10,000 records.");
  const customers: DirectoryCustomer[] = [];
  let reportDate = "";
  for (const [i, cells] of table.rows.entries()) {
    const row = table.rowNumbers?.[i] ?? i + 2;
    if (cells.slice(labels.length).some(v => v != null && String(v).trim())) throw new Error(`Unexpected extra values at row ${row}.`);
    const get = (key: string) => cells[labels.indexOf(key)];
    const scalar = (key: string) => { const value = get(key); if (value == null) return ""; if (typeof value !== "string" && typeof value !== "number") throw new Error(`Use plain text contact fields at row ${row}.`); return String(value).trim(); };
    const name = scalar("name").replace(/\s+/g, " ");
    if (!name || name.length > 200 || !/\p{L}/u.test(name)) throw new Error(`Customer name missing or invalid at row ${row}.`);
    const date = parseBusinessDate(get("date"));
    if (!date || date > chicagoToday() || (reportDate && date !== reportDate)) throw new Error(`Specify the same valid, non-future Report Date for every customer (row ${row}).`);
    reportDate = date;
    const homePhone = phoneKey(scalar("home"));
    customers.push({ row, name, phone: phoneKey(scalar("phone")) ?? homePhone, homePhone, email: emailKey(scalar("email")) });
  }
  return { reportDate, customers };
}

/** Printed All Customers report: six populated lines and one spacer per customer.
 * Keep only the name, home phone and email. Never retain finance/credit-app cells. */
export async function parseCustomerDirectory(bytes: Uint8Array, fileName: string) {
  if (!/\.(xlsx|csv)$/i.test(fileName) || !bytes.length || bytes.length > DIRECTORY_MAX_BYTES) throw new Error("Choose an All Customers workbook or customer-only CSV/Excel table, up to 10 MB.");
  if (/\.csv$/i.test(fileName)) return parseTabularDirectory(await readTable(bytes, fileName));
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer); } catch { throw new Error("The Excel workbook could not be read. Export All Customers again."); }
  const sheet = workbook.worksheets[0];
  const cell = (row: number, col: number) => { const v = sheet?.getRow(row).getCell(col).value; return typeof v === "string" ? v.trim() : ""; };
  if (sheet && workbook.worksheets.length === 1 && cell(1, 1).toLowerCase() !== "all customers") {
    if (sheet.columnCount > 5 || sheet.rowCount > MAX_CUSTOMERS + 1) throw new Error("Use a single customer-only table with no more than five columns and 10,000 customers.");
    const rows: unknown[][] = [], rowNumbers: number[] = [];
    sheet.eachRow({ includeEmpty: false }, (row, number) => { if (number > 1) { rows.push(Array.from({ length: sheet.columnCount }, (_, i) => row.getCell(i + 1).value)); rowNumbers.push(number); } });
    return parseTabularDirectory({ headers: Array.from({ length: sheet.columnCount }, (_, i) => cell(1, i + 1)), rows, rowNumbers });
  }
  if (!sheet || workbook.worksheets.length !== 1 || cell(1, 1).toLowerCase() !== "all customers" || sheet.columnCount > 50 || sheet.rowCount > 7 * MAX_CUSTOMERS + 7) throw new Error("Select the printed All Customers Excel report, not an account or payment report.");
  if (!/^Run Date:\s*\d{1,2}\/\d{1,2}\/\d{4}/i.test(cell(6, 1))) throw new Error("The customer directory report date is missing.");
  const reportDate = cell(6, 1).match(/\d{1,2}\/\d{1,2}\/\d{4}/)![0];
  const [month, day, year] = reportDate.split("/").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (calendarDate.getUTCFullYear() !== year || calendarDate.getUTCMonth() !== month - 1 || calendarDate.getUTCDate() !== day) throw new Error("The customer directory report date is invalid.");
  const customers: DirectoryCustomer[] = [];
  for (let row = 8; row <= sheet.rowCount; row += 7) {
    const blank = (n: number) => !sheet.getRow(n).hasValues;
    if (blank(row) && row === sheet.rowCount) break;
    if (cell(row, 4) !== "Sales Rep" || cell(row, 6) !== "Inquiry Type" || cell(row, 8) !== "Created" || cell(row + 1, 6) !== "Status" || cell(row + 2, 4) !== "Source" || cell(row + 4, 10) !== "Work Phone" || cell(row + 5, 8) !== "Visit Date" || !blank(row + 6)) throw new Error(`Unexpected customer report layout at row ${row}. Export the complete printed report again.`);
    const name = cell(row, 1).replace(/\s+/g, " ");
    if (!name || name.length > 200 || !/\p{L}/u.test(name)) throw new Error(`Customer name missing or invalid at row ${row}.`);
    const phones = /^H:\s*(.*?)\s*C:\s*(.*)$/i.exec(cell(row + 2, 1));
    if (!phones) throw new Error(`Unexpected phone field at row ${row + 2}. Export the report again.`);
    const homePhone = phoneKey(phones[1]);
    const mobile = phoneKey(phones[2]);
    customers.push({ row, name, phone: mobile ?? homePhone, homePhone, email: emailKey(cell(row + 1, 1)) });
  }
  if (!customers.length) throw new Error("The customer directory contains no customer records.");
  return { reportDate, customers };
}

const keys = (name: string, phone: string | null, email: string | null) => [`name:${nameKey(name)}`, ...(phone ? [`phone:${phone}`] : []), ...(email ? [`email:${email}`] : [])];
export function classifyDirectory(customers: DirectoryCustomer[], existing: DirectoryExisting[]): DirectoryDecision[] {
  const current = new Set(existing.flatMap(c => [ ...keys(c.displayName, phoneKey(c.phoneNumber), emailKey(c.email)), ...c.contactPoints.flatMap(p => { const v = p.type === "PHONE" ? phoneKey(p.normalizedValue) : p.type === "EMAIL" ? emailKey(p.normalizedValue) : null; return v ? [`${p.type.toLowerCase()}:${v}`] : []; }) ]));
  const counts = new Map<string, number>();
  const sourceKeys = (c: DirectoryCustomer) => [...new Set([...keys(c.name, c.phone, c.email), ...(c.homePhone ? [`phone:${c.homePhone}`] : [])])];
  for (const c of customers) for (const k of sourceKeys(c)) counts.set(k, (counts.get(k) ?? 0) + 1);
  return customers.map(c => {
    const k = sourceKeys(c);
    if (k.some(v => current.has(v))) return { ...c, result: "EXISTING", reason: "Possible existing CRM record; no change" };
    if (!c.phone && !c.email) return { ...c, result: "REVIEW", reason: "No valid phone or email" };
    if (k.some(v => (counts.get(v) ?? 0) > 1)) return { ...c, result: "REVIEW", reason: "Repeated name, phone or email in report" };
    return { ...c, result: "NEW", reason: "No matching CRM identity or repeated source contact" };
  });
}

export function directorySummary(rows: DirectoryDecision[]) {
  return { total: rows.length, new: rows.filter(r => r.result === "NEW").length, existing: rows.filter(r => r.result === "EXISTING").length, review: rows.filter(r => r.result === "REVIEW").length };
}
