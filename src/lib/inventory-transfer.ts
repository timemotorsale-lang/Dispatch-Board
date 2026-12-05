import Papa from "papaparse";

export const IMPORT_FIELDS = [
  ["vin", "VIN"], ["stockNumber", "Stock number"], ["vehicleNumber", "Vehicle number"],
  ["year", "Year"], ["make", "Make"], ["model", "Model"], ["color", "Color"],
  ["nonVinReason", "Non-VIN exception reason"],
] as const;
export const EXPORT_FIELDS = [...IMPORT_FIELDS.filter(([key]) => key !== "nonVinReason"),
  ["inventoryNumber", "Inventory number"], ["lifecycleStage", "Stage"],
  ["operatingState", "State"], ["location", "Location"], ["financialAcquiredAt", "Acquired at"],
] as const;
export type ImportField = typeof IMPORT_FIELDS[number][0];
export type Mapping = Partial<Record<ImportField, string>>;
export type TransferRow = { row: number; status: "READY" | "INVALID" | "DUPLICATE" | "CREATED" | "REVIEW" | "FAILED"; vehicle: string; message: string; values?: Record<string, string>; vehicleId?: string };
export type SavedImportPreview = { batchId: string; expiresAt: string; rows: TransferRow[] };
export type ImportPreview = SavedImportPreview | { batchId: null; pausedReason: string; rows: TransferRow[] };
export const MAX_IMPORT_ROWS = 500;
export const MAX_INVENTORY_ACTIVATION_ROWS = 25;
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_INVENTORY_SOURCE_COLUMNS = 512;
export const INVENTORY_DELIMITERS = [",", "\t", ";", "|"] as const;
export type InventoryDelimiter = typeof INVENTORY_DELIMITERS[number];
export type WorkbookInspection = { sheets: { id: number; name: string }[]; sheetId?: number; csv?: string };

export function parseInventoryCsv(csv: string) {
  if (new TextEncoder().encode(csv).length > MAX_CSV_BYTES) throw new Error("CSV must be 2 MB or smaller.");
  const result = Papa.parse<string[]>(csv.replace(/^\uFEFF/, ""), { skipEmptyLines: "greedy" });
  if (result.errors.length) throw new Error(`Invalid CSV: ${result.errors[0].message}`);
  const [rawHeaders, ...rows] = result.data;
  const headers = rawHeaders?.map(header => header.trim()) ?? [];
  if (!headers.length || headers.some(header => !header) || new Set(headers).size !== headers.length) throw new Error("CSV needs unique, non-empty column headers.");
  if (headers.length > 60) throw new Error("CSV supports at most 60 columns.");
  if (!rows.length || rows.length > MAX_IMPORT_ROWS) throw new Error(`CSV must contain 1 to ${MAX_IMPORT_ROWS} vehicle rows.`);
  if (rows.some(row => row.length !== headers.length)) throw new Error("Every CSV row must have the same number of columns as the header.");
  if (rows.some(row => row.some(cell => cell.length > 500))) throw new Error("CSV values must be 500 characters or fewer.");
  return { headers, rows };
}

export function decodeInventorySpreadsheetText(bytes: ArrayBuffer) {
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true }).decode(bytes);
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true }).decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("windows-1252").decode(bytes); }
}

// Inventory-only: keep the stricter legacy parser for Purchase and DealerCenter reports.
export function parseInventorySpreadsheet(text: string, delimiter?: InventoryDelimiter) {
  if (new TextEncoder().encode(text).length > MAX_CSV_BYTES) throw new Error("Spreadsheet data must be 2 MB or smaller.");
  if (text.includes("\0")) throw new Error("Choose a CSV, TSV, or XLSX spreadsheet.");
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const result = Papa.parse<string[]>(normalized, {
    skipEmptyLines: false,
    ...(delimiter ? { delimiter } : {}),
    delimitersToGuess: [...INVENTORY_DELIMITERS]
  });
  const error = result.errors.find(issue => issue.code !== "UndetectableDelimiter");
  if (error) throw new Error("Invalid spreadsheet: " + error.message);
  const populated = result.data.map((cells, index) => ({ cells, row: index + 1 })).filter(record => record.cells.some(cell => cell.trim()));
  const [head, ...sourceRows] = populated;
  const rows = sourceRows.map(record => record.cells);
  const headers = head?.cells.map((column) => column.trim()) ?? [];
  if (headers.length > MAX_INVENTORY_SOURCE_COLUMNS) throw new Error("Spreadsheets can have up to " + MAX_INVENTORY_SOURCE_COLUMNS + " columns. Remove unused columns and try again.");
  if (!headers.length || headers.every(column => !column)) throw new Error("The first populated row must contain column headers.");
  if (!rows.length || rows.length > MAX_IMPORT_ROWS) throw new Error("The file must have 1 to " + MAX_IMPORT_ROWS + " vehicle rows.");

  // Provide distinct, stable labels for blank or repeated headers without shifting column positions.
  const aliases = new Set(headers.filter(Boolean));
  const used = new Set<string>();
  const sourceHeaders = headers.map((column, index) => {
    if (column && !used.has(column)) { used.add(column); return column; }
    let label = (column || "Unnamed") + " [column " + (index + 1) + "]";
    while (used.has(label) || aliases.has(label)) label += "*";
    used.add(label);
    return label;
  });
  return { headers: sourceHeaders, rows, sourceRows, delimiter: result.meta.delimiter, unevenRows: rows.filter(row => row.length !== headers.length).length };
}

const importAliases: Partial<Record<ImportField, readonly string[]>> = {
  vin: ["VIN number", "Vehicle VIN", "Vehicle identification number"],
  stockNumber: ["Stock", "Stock #", "Stock no", "Stock num", "Vehicle stock number"],
  vehicleNumber: ["Vehicle #", "Vehicle no"],
  year: ["Model year", "Vehicle year"],
  make: ["Vehicle make", "Manufacturer"],
  model: ["Vehicle model", "Model name"],
  color: ["Exterior color", "Exterior colour", "Ext color", "Vehicle color"],
  nonVinReason: ["VIN exception reason", "Non-VIN reason"]
};
const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const originalHeading = (value: string) => value.replace(/ \[column \d+\]\**$/, "");

export function suggestMapping(headers: string[]): Mapping {
  const mapping: Mapping = {};
  for (const [key, label] of IMPORT_FIELDS) {
    const exact = new Set([compact(key), compact(label)]);
    const aliases = new Set((importAliases[key] ?? []).map(compact));
    const matches = (names: Set<string>) => headers.filter(value => names.has(compact(originalHeading(value))));
    const direct = matches(exact);
    const candidates = direct.length ? direct : matches(aliases);
    if (candidates.length === 1 && !Object.values(mapping).includes(candidates[0])) mapping[key] = candidates[0];
  }
  return mapping;
}

export function prepareInventorySpreadsheet(csv: string, mapping: Mapping, delimiter?: InventoryDelimiter) {
  const { headers, sourceRows } = parseInventorySpreadsheet(csv, delimiter);
  const selected = IMPORT_FIELDS.map(([key]) => mapping[key]).filter(Boolean);
  if (new Set(selected).size !== selected.length) throw new Error("Each source column can only be mapped once.");
  if (selected.some(header => !headers.includes(header!))) throw new Error("Mapped column was not found in the spreadsheet.");
  if (!mapping.vin && !mapping.nonVinReason) throw new Error("Map VIN or a documented non-VIN exception reason.");
  const fields = IMPORT_FIELDS.flatMap(([key]) => mapping[key] ? [{ key, index: headers.indexOf(mapping[key]!) }] : []);
  return sourceRows.map(({ cells, row }) => {
    const values = Object.fromEntries(fields.map(field => [field.key, cells[field.index]?.trim() ?? ""]));
    let issue: string | undefined;
    if (cells.length > headers.length) {
      issue = "This row has more columns than the header. Check for a missing quote or separator.";
    } else if (cells.length < headers.length) {
      issue = "This row has fewer columns than the header. Check for a missing cell or separator.";
    }
    return { row, values: issue ? {} : values, issue };
  });
}

export function mapInventoryCsv(csv: string, mapping: Mapping, delimiter?: InventoryDelimiter) {
  return prepareInventorySpreadsheet(csv, mapping, delimiter).map(record => {
    if (record.issue) throw new Error("Row " + record.row + ": " + record.issue);
    return record.values;
  });
}

export function inventoryCsv(headers: string[], rows: (string | number | null)[][]) {
  return "\uFEFF" + Papa.unparse({ fields: headers, data: rows }, { escapeFormulae: true, newline: "\r\n" });
}
