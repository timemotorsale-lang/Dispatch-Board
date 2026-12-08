import { IMPORT_FIELDS, MAX_INVENTORY_SOURCE_COLUMNS, type Mapping } from "./inventory-transfer";
import { normalizeExportOptions } from "./inventory-export";

export type ImportTransferPreset = { kind: "import"; name: string; headers: string[]; mapping: Mapping };
export type ExportTransferPreset = { kind: "export"; name: string; columns: string[]; aliases: Record<string, string>; format: "csv" | "tsv" | "json"; stage: string; scope: "open" | "closed" | "all" };
export type TransferPreset = ImportTransferPreset | ExportTransferPreset;

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Enter valid preset settings.");
  return value as Record<string, unknown>;
};
function presetHeaders(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_INVENTORY_SOURCE_COLUMNS || new Set(value).size !== value.length || value.some(header => typeof header !== "string" || !header.trim() || header.length > 160)) throw new Error("Use a spreadsheet with valid column headings before saving a preset.");
  return [...value].sort();
}
export function normalizeTransferPreset(value: unknown): TransferPreset {
  const input = object(value);
  const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _()./-]{0,59}$/u.test(name)) throw new Error("Give the preset a short name starting with a letter or number.");
  if (input.kind === "import") {
    const headers = presetHeaders(input.headers);
    const fields = object(input.mapping);
    const mapping: Mapping = {};
    for (const [key, label] of IMPORT_FIELDS) {
      const header = fields[key];
      if (header === undefined || header === "") continue;
      if (typeof header !== "string" || !headers.includes(header) || Object.values(mapping).includes(header)) throw new Error("Select a unique source heading for " + label + ".");
      mapping[key] = header;
    }
    if (!mapping.vin && !mapping.nonVinReason) throw new Error("Map VIN or the non-VIN exception reason before saving.");
    return { kind: "import", name, headers, mapping };
  }
  if (input.kind !== "export") throw new Error("Choose the type of transfer preset.");
  const { columns, headers, format, stage, scope } = normalizeExportOptions(input);
  return { kind: "export", name, columns, aliases: Object.fromEntries(columns.map((column, index) => [column, headers[index]])), format, stage: stage ?? "", scope };
}
export function applyImportTransferPreset(preset: ImportTransferPreset, headers: string[]) {
  const sorted = presetHeaders(headers);
  if (preset.headers.length !== sorted.length || preset.headers.some((header, i) => header !== sorted[i])) throw new Error("Spreadsheet headings changed. Review the column mapping before importing or save a new preset.");
  return { ...preset.mapping };
}
