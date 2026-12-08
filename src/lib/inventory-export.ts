import Papa from "papaparse";
import { EXPORT_FIELDS, inventoryCsv } from "./inventory-transfer";

export const exportFormats = {
  csv: { contentType: "text/csv; charset=utf-8", label: "CSV spreadsheet" },
  tsv: { contentType: "text/tab-separated-values; charset=utf-8", label: "TSV spreadsheet" },
  json: { contentType: "application/json; charset=utf-8", label: "JSON records" },
} as const;

export const inventoryExportProfiles = [
  { id: "inventory", name: "Inventory report", columns: ["vin", "stockNumber", "year", "make", "model", "lifecycleStage", "operatingState", "location"] },
  { id: "handoff", name: "Application handoff", columns: ["vin", "stockNumber", "vehicleNumber", "year", "make", "model", "color", "inventoryNumber", "location", "financialAcquiredAt"] },
] as const;

export const exportStages = [
  "PURCHASED_OR_TRADE_IN", "TRANSPORTATION", "RECEIVED", "INSPECTION", "RECONDITIONING", "TITLE_DOCUMENT_READINESS", "PHOTOGRAPHY_MERCHANDISING", "FRONTLINE_READY", "RESERVED_DEAL_PENDING", "SOLD", "DELIVERED", "WHOLESALED_OR_OTHER_DISPOSITION",
] as const;
type Cell = string | number | null;

export function normalizeExportOptions(input: Record<string, unknown>): { columns: string[]; headers: string[]; format: keyof typeof exportFormats; scope: "open" | "closed" | "all"; stage?: (typeof exportStages)[number] } {
  const columns = Array.isArray(input.columns) ? input.columns : [];
  if (!columns.length || new Set(columns).size !== columns.length || columns.some(key => typeof key !== "string" || !EXPORT_FIELDS.some(([field]) => field === key))) {
    throw new Error("Choose valid export columns.");
  }
  const format = input.format ?? "csv";
  if (format !== "csv" && format !== "tsv" && format !== "json") throw new Error("Choose a supported export format.");
  const rawAliases = input.aliases ?? {};
  if (!rawAliases || typeof rawAliases !== "object" || Array.isArray(rawAliases)) throw new Error("Enter valid column headings.");
  for (const [key, value] of Object.entries(rawAliases)) {
    if (!columns.includes(key) || typeof value !== "string" || (value.trim() && !/^[\p{L}\p{N}][\p{L}\p{N} _./#-]{0,63}$/u.test(value.trim()))) throw new Error("Custom headings must start with a letter or number and use no more than 64 characters.");
  }
  const aliases = rawAliases as Record<string, string | undefined>;
  const headers = columns.map(key => (Object.hasOwn(aliases, key) ? aliases[key]?.trim() : undefined) || (format === "json" ? key : EXPORT_FIELDS.find(([field]) => field === key)![1])) as string[];
  if (new Set(headers.map(header => header.toLowerCase())).size !== headers.length) throw new Error("Column headings must be unique.");
  const stage = input.stage == null || input.stage === "" ? undefined : exportStages.find(value => value === input.stage);
  if (!stage && input.stage != null && input.stage !== "") throw new Error("Choose a valid inventory stage.");
  const scope = input.scope ?? "open";
  if (scope !== "open" && scope !== "closed" && scope !== "all") throw new Error("Choose a valid inventory scope.");
  return { columns: columns as string[], headers, format, stage, scope };
}

export function serializeInventoryExport(format: keyof typeof exportFormats, headers: string[], rows: Cell[][]) {
  if (format === "csv") return inventoryCsv(headers, rows);
  if (format === "tsv") return "\uFEFF" + Papa.unparse({ fields: headers, data: rows }, { delimiter: "\t", escapeFormulae: true, newline: "\r\n" });
  return JSON.stringify(rows.map(row => Object.fromEntries(headers.map((key, index) => [key, row[index]]))), null, 2) + "\n";
}
