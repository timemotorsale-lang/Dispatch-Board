import type { AccountingImportKind } from "./types";

export type { AccountingImportKind } from "./types";

export interface AccountingImportRow {
  date: string;
  description: string;
  cents: number;
  sourceKey: string | null;
  group?: string;
  grossCents?: number;
  feeCents?: number;
  status?: "PENDING" | "POSTED" | "REMOVED";
  replacesKey?: string;
  sourceAccount?: string;
}

export interface AccountingImportPreview {
  rows: AccountingImportRow[];
  errors: string[];
  ignored: number;
}

const MAX_CSV_LENGTH = 2_000_000;
const MAX_ROWS = 10_000;
const MAX_COLUMNS = 128;
const MAX_CENTS = 2_147_483_647;
const MAX_DESCRIPTION = 2_000;
const MAX_ACCOUNT = 200;
const INVALID_TEXT = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,127}$/;

interface CsvRecord {
  line: number;
  cells: string[];
  error?: string;
}

// Tracks physical start lines, even when a quoted cell spans multiple lines.
function* readCsv(csv: string): Generator<CsvRecord, void> {
  let line = 1;
  let start = 1;
  let cells: string[] = [];
  let cell = "";
  let state: "bare" | "quoted" | "closed" | "invalid" = "bare";
  let error: string | undefined;

  function appendCell() {
    if (cells.length < MAX_COLUMNS) cells.push(cell);
    else error ??= "Too many columns.";
    cell = "";
  }

  for (let i = csv.charCodeAt(0) === 0xfeff ? 1 : 0; i < csv.length; i++) {
    const char = csv[i];
    if (char === "\r" || char === "\n") {
      if (char === "\r" && csv[i + 1] === "\n") i++;
      line++;
      if (state === "quoted") {
        cell += "\n";
      } else {
        appendCell();
        yield { line: start, cells, error };
        start = line;
        cells = [];
        state = "bare";
        error = undefined;
      }
    } else if (state === "quoted") {
      if (char !== '"') cell += char;
      else if (csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else state = "closed";
    } else if (state !== "invalid") {
      if (char === ",") {
        appendCell();
        state = "bare";
      } else if (char === '"' && state === "bare" && !cell) {
        state = "quoted";
      } else if (char === '"' || state === "closed") {
        error = "Invalid CSV quoting.";
        state = "invalid";
      } else cell += char;
    }
  }

  if (cells.length || cell || state !== "bare") {
    appendCell();
    yield { line: start, cells, error: state === "quoted" ? "Unclosed quoted field." : error };
  }
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function parseDate(text: string): string | undefined {
  const yearFirst = /^(\d{4})([-/])(\d{1,2}|[A-Za-z]{3,9})\2(\d{1,2})(st|nd|rd|th)?$/i.exec(text);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!yearFirst && !us) return;
  const year = Number(yearFirst?.[1] ?? us?.[3]);
  const monthText = (yearFirst?.[3] ?? us![1]).toLowerCase();
  const month = /^\d+$/.test(monthText) ? Number(monthText) : MONTHS.findIndex((name) =>
    name.toLowerCase() === monthText || name.slice(0, 3).toLowerCase() === monthText) + 1;
  const day = Number(yearFirst?.[4] ?? us?.[2]);
  const daysInMonth = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1900 || year > 2199 || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) return;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseMoney(text: string): number | undefined {
  // Decimal major units only. Compute cents without floating-point rounding.
  if (text.length > 32) return;
  const negative = text.startsWith("(") && text.endsWith(")");
  const match = /^([+-]?)\$?((?:\d{1,3}(?:,\d{3})+|\d+)?)(?:\.(\d{1,2}))?$/.exec(negative ? text.slice(1, -1) : text);
  if (!match || (!match[2] && !match[3]) || (negative && match[1])) return;
  const cents = Number(match[2].replaceAll(",", "")) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  if (cents > MAX_CENTS) return;
  return cents && (negative || match[1] === "-") ? -cents : cents;
}

const headerKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, "");
const aliases = {
  date: ["date", "transaction date", "posted date", "posting date", "settlement date", "created date"],
  description: ["description", "transaction description", "line description", "memo", "details", "payee", "name"],
  amount: ["signed amount", "amount", "transaction amount"],
  debit: ["debit", "debit amount", "withdrawal", "withdrawals", "money out"],
  credit: ["credit", "credit amount", "deposit", "deposits", "money in"],
  account: ["account", "account name", "source account", "payment account", "ledger account"],
  gross: ["gross", "gross amount"],
  fee: ["fee", "fees", "fee amount", "processing fee"],
  net: ["net", "net amount"],
  payoutId: ["payout id", "settlement id", "payout group", "payout", "batch id"],
  providerId: ["provider id", "provider transaction id", "transaction id", "source key", "id"],
  status: ["status", "event type", "event"],
  replacesKey: ["replaces key", "replaces id", "replaces provider id", "pending transaction id"],
} as const;

type Field = keyof typeof aliases;
const mappingNames: Partial<Record<Field, string>> = {
  account: "sourceAccount", payoutId: "group", providerId: "sourceKey",
};

/**
 * Preview a comma-delimited file with the first nonblank record as headers.
 * Map logical fields to header labels, e.g. { date: "Effective", amount: "Total" }.
 * Mapping keys are the fields in `aliases`, plus sourceAccount/group/sourceKey
 * as synonyms for account/payoutId/providerId. Explicit mappings override aliases.
 * Limits: 2M UTF-16 code units, 10,000 records after the header (including blank
 * records), 128 columns, 2,000 description and 200 account code units, and
 * ASCII identifier tokens of up to 128 characters (see IDENTIFIER).
 * Dates: year-first numeric or English month, or US M/D/YYYY, years 1900–2199.
 * Money: signed decimal dollars (optional $, US grouping, or parentheses), at
 * most two decimal places and 2,147,483,647 absolute cents. Import one currency
 * per feed. Signed amount takes precedence over aliased debit/credit unless the
 * caller explicitly maps debit/credit. To omit a column, remove it from the CSV.
 * BANK: credit minus debit, with debit stored as a magnitude or pre-signed.
 * WAVE: accepts the official statement Date/Description/Amount onboarding shape
 * and flat account/description/date/debit/credit ledger detail. Export one account
 * or flatten report sections to detail rows with Account populated. Journal signs
 * are debit minus credit (asset convention); swap explicit mappings to reverse.
 * With an account column, the sourceAccount argument selects the exact trimmed
 * Wave account (case-sensitive); without that column it labels a single-account file.
 * https://support.waveapps.com/hc/en-us/articles/208621626
 * https://support.waveapps.com/hc/en-us/articles/38991118101908
 * PROCESSOR: payout ID groups detail rows, never identifies a row. Net or signed
 * amount is the cash movement. Otherwise compute gross minus fee. Positive fee
 * is a cost; negative fee is a rebate. Signed refunds remain negative. Where all
 * values are present, the totals must reconcile; no amount is inferred from type.
 * TEST_FEED: trusted sandbox fixtures only. Provider ID is required, with no
 * synthesized keys. Status defaults to POSTED if no status column exists. A posted
 * event may replace another ID; CORRECTED means POSTED with a distinct replacesKey.
 * REMOVED is a dated tombstone and may omit amount (represented as 0), not a cash
 * movement. Keep file order, including repeat IDs; the caller applies lifecycle rules.
 * Other kinds accept an ID only when explicitly mapped to a stable detail-row ID.
 * Ignored counts blank and filtered records, not invalid rows. Errors contain no
 * source values. Preview strings are untrusted text, not spreadsheet-ready output.
 */
export function parseAccountingCsv(
  csv: string, kind: AccountingImportKind, mapping?: Record<string, string>, sourceAccount?: string, noHeader = false,
): AccountingImportPreview {
  const failure = (error: string): AccountingImportPreview => ({ rows: [], errors: [error], ignored: 0 });
  if (csv.length > MAX_CSV_LENGTH) return failure("CSV exceeds the input size limit.");
  const accountFilter = sourceAccount?.trim() || undefined;
  if (accountFilter && (accountFilter.length > MAX_ACCOUNT || /[\r\n\t]/.test(accountFilter) || INVALID_TEXT.test(accountFilter))) {
    return failure("Invalid source account.");
  }

  const reader = readCsv(csv);
  let header = reader.next().value;
  while (header && isBlank(header)) header = reader.next().value;
  if (!header) return failure(noHeader ? "CSV has no transaction rows." : "CSV has no header.");
  if (header.error) return failure(`Line ${header.line}: ${header.error}`);
  const columns = new Map<string, number>();
  for (const [index, label] of header.cells.entries()) {
    const key = noHeader ? "column" + (index + 1) : headerKey(label);
    if (!key) return failure("CSV contains an empty or unsupported header.");
    if (columns.has(key)) return failure("CSV contains duplicate or equivalent headers.");
    columns.set(key, index);
  }

  const fields: Field[] = ["date", "description", "amount", "account", "providerId"];
  if (kind === "BANK" || kind === "WAVE") fields.push("debit", "credit");
  if (kind === "PROCESSOR") fields.push("payoutId", "gross", "fee", "net");
  if (kind === "TEST_FEED") fields.push("status", "replacesKey");
  const selected = new Map<Field, number>();
  const explicit = new Set<Field>();
  for (const field of fields) {
    const alternate = mappingNames[field];
    const keys = alternate ? [field, alternate] : [field];
    const overrides = keys.filter((key) => mapping && Object.hasOwn(mapping, key)).map((key) => mapping![key]);
    if (overrides.length) {
      const candidates = overrides.map((label) => typeof label === "string" ? headerKey(label) : "");
      const index = columns.get(candidates[0]);
      if (index === undefined || candidates.some((key) => key !== candidates[0])) {
        return failure(`Invalid column mapping for ${field}.`);
      }
      explicit.add(field);
      selected.set(field, index);
    } else if (field !== "providerId" || kind === "TEST_FEED") {
      for (const label of aliases[field]) {
        const index = columns.get(headerKey(label));
        if (index !== undefined) {
          selected.set(field, index);
          break;
        }
      }
    }
  }

  const split = (kind === "BANK" || kind === "WAVE") && !explicit.has("amount") &&
    (!selected.has("amount") || explicit.has("debit") || explicit.has("credit"));
  if (explicit.has("amount") && (explicit.has("debit") || explicit.has("credit"))) {
    return failure("Map either signed amount or debit/credit, not both.");
  }
  // A single column cannot fill two active roles (e.g. both debit and credit).
  const activeFields = fields.filter((field) => split ? field !== "amount" : field !== "debit" && field !== "credit");
  const activeColumns = activeFields.flatMap((field) => selected.has(field) ? [selected.get(field)] : []);
  if (new Set(activeColumns).size !== activeColumns.length) return failure("A column maps to more than one field.");
  const required: Field[] = kind === "TEST_FEED" ? ["date", "providerId"] : ["date", "description"];
  if (kind === "PROCESSOR") required.push("payoutId");
  for (const field of required) if (!selected.has(field)) return failure(`Missing ${field} column.`);
  if (kind === "PROCESSOR") {
    if (!selected.has("net") && !selected.has("amount") && !(selected.has("gross") && selected.has("fee"))) {
      return failure("Missing net, signed amount, or gross and fee columns.");
    }
  } else if (split ? !selected.has("debit") && !selected.has("credit") : !selected.has("amount") && kind !== "TEST_FEED") {
    return failure("Missing signed amount or debit/credit columns.");
  }

  const preview: AccountingImportPreview = { rows: [], errors: [], ignored: 0 };
  let count = 0;
  const first = header;
  function* transactions() {
    if (noHeader) yield first;
    yield* reader;
  }
  for (const record of transactions()) {
    if (++count > MAX_ROWS) return failure("CSV exceeds the 10,000-record limit.");
    if (record.error) {
      preview.errors.push(`Line ${record.line}: ${record.error}`);
      continue;
    }
    if (isBlank(record)) {
      preview.ignored++;
      continue;
    }
    if (record.cells.length !== header.cells.length) {
      preview.errors.push(`Line ${record.line}: Column count does not match ${noHeader ? "the first record" : "the header"}.`);
      continue;
    }
    const get = (field: Field) => record.cells[selected.get(field) ?? -1]?.trim() ?? "";
    const account = get("account");
    if (selected.has("account") && (!account || account.length > MAX_ACCOUNT || /[\r\n\t]/.test(account) || INVALID_TEXT.test(account))) {
      preview.errors.push(`Line ${record.line}: Invalid or missing source account.`);
      continue;
    }
    if (kind === "WAVE" && accountFilter && account && account !== accountFilter) {
      preview.ignored++;
      continue;
    }
    const result = parseRow(kind, split, get, selected.has("status"), account || accountFilter);
    if (typeof result === "string") preview.errors.push(`Line ${record.line}: ${result}`);
    else preview.rows.push(result);
  }
  return preview;
}

function isBlank(record: CsvRecord): boolean {
  return !record.error && record.cells.every((cell) => !cell.trim());
}

function parseRow(
  kind: AccountingImportKind, split: boolean, get: (field: Field) => string, hasStatus: boolean, sourceAccount?: string,
): AccountingImportRow | string {
  const date = parseDate(get("date"));
  if (!date) return "Invalid or missing date.";
  const description = get("description");
  if (description.length > MAX_DESCRIPTION || INVALID_TEXT.test(description)) return "Invalid description.";
  const sourceKey = get("providerId") || null;
  if (sourceKey && !IDENTIFIER.test(sourceKey)) return "Invalid source ID.";
  const row = { date, description, sourceKey, ...(sourceAccount ? { sourceAccount } : {}) };

  if (kind === "PROCESSOR") {
    const group = get("payoutId");
    if (!IDENTIFIER.test(group)) return "Invalid or missing payout ID.";
    const [gross, fee, net, amount] = [get("gross"), get("fee"), get("net"), get("amount")];
    const [grossCents, feeCents, netCents, amountCents] = [gross, fee, net, amount].map(parseMoney);
    if ((gross && grossCents === undefined) || (fee && feeCents === undefined) ||
        (net && netCents === undefined) || (amount && amountCents === undefined)) return "Invalid settlement amount.";
    const calculated = grossCents !== undefined && feeCents !== undefined ? grossCents - feeCents : undefined;
    const cents = netCents ?? amountCents ?? calculated;
    if (cents === undefined || Math.abs(cents) > MAX_CENTS) return "Missing or out-of-range settlement amount.";
    if ((netCents !== undefined && amountCents !== undefined && netCents !== amountCents) ||
        (calculated !== undefined && calculated !== cents)) return "Settlement amounts do not reconcile.";
    return { ...row, cents, group, ...(grossCents === undefined ? {} : { grossCents }), ...(feeCents === undefined ? {} : { feeCents }) };
  }

  if (kind === "TEST_FEED") {
    if (!sourceKey) return "Missing provider ID.";
    const event = hasStatus ? get("status").toUpperCase() : "POSTED";
    if (event !== "PENDING" && event !== "POSTED" && event !== "REMOVED" && event !== "CORRECTED") return "Invalid feed status.";
    const status = event === "CORRECTED" ? "POSTED" : event;
    const replacesKey = get("replacesKey");
    if ((event === "CORRECTED" && !replacesKey) ||
        (replacesKey && (!IDENTIFIER.test(replacesKey) || replacesKey === sourceKey || status !== "POSTED"))) {
      return "Invalid or missing replacement ID.";
    }
    const amount = get("amount");
    const cents = status === "REMOVED" && !amount ? 0 : parseMoney(amount);
    if (cents === undefined) return "Invalid or missing amount.";
    return { ...row, cents, status, ...(replacesKey ? { replacesKey } : {}) };
  }

  if (split) {
    const debitText = get("debit");
    const creditText = get("credit");
    const debit = debitText ? parseMoney(debitText) : 0;
    const credit = creditText ? parseMoney(creditText) : 0;
    if ((!debitText && !creditText) || debit === undefined || credit === undefined || credit < 0 ||
        (kind === "WAVE" && debit < 0) || (debit !== 0 && credit !== 0)) return "Invalid debit/credit amount.";
    return { ...row, cents: kind === "WAVE" ? debit - credit : credit - Math.abs(debit) };
  }
  const cents = parseMoney(get("amount"));
  return cents === undefined ? "Invalid or missing amount." : { ...row, cents };
}

export interface AccountingImportOverlap {
  /** Inclusive confirmed overlap, not inferred from first/last transaction dates. */
  from: string;
  through: string;
}

/**
 * Suppress at most the already imported multiplicity of each EXACT normalized row
 * in a caller-certified overlap. Both files must describe the same source stream,
 * account, currency and mapping/sign conventions, and both must be complete for
 * every day in the overlap (no missing lines, partial-day exports, or revisions).
 * Pass only prior persisted occurrences from that stream, not the history of all
 * upload attempts. If coverage is missing, invalid, or uncertain, skip nothing and
 * let the caller review potential duplicates. Never dedup keyed rows, tombstones,
 * pending rows or replacements. A persisted POSTED means the same as no status.
 * Absence from the incoming file never implies removal. Call within the parent's
 * persistence concurrency boundary if parallel overlapping uploads are possible.
 */
export function dedupeOverlappingAccountingRows<T extends AccountingImportRow>(
  incoming: readonly T[], previous: readonly AccountingImportRow[], overlap?: AccountingImportOverlap,
): { rows: T[]; skipped: number } {
  if (!overlap || parseDate(overlap.from) !== overlap.from || parseDate(overlap.through) !== overlap.through ||
      overlap.from > overlap.through) return { rows: [...incoming], skipped: 0 };
  const { from, through } = overlap;
  function key(row: AccountingImportRow): string | undefined {
    if (row.sourceKey !== null || row.status === "PENDING" || row.status === "REMOVED" ||
        row.replacesKey !== undefined || row.date < from || row.date > through) return;
    return JSON.stringify([row.date, row.description, row.cents, row.sourceAccount, row.group, row.grossCents, row.feeCents]);
  }

  const available = new Map<string, number>();
  for (const row of previous) {
    const match = key(row);
    if (match !== undefined) available.set(match, (available.get(match) ?? 0) + 1);
  }
  const rows = incoming.filter((row) => {
    const match = key(row);
    if (match === undefined) return true;
    const remaining = available.get(match) ?? 0;
    if (!remaining) return true;
    available.set(match, remaining - 1);
    return false;
  });
  return { rows, skipped: incoming.length - rows.length };
}
