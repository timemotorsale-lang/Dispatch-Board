import { MAX_CSV_BYTES, MAX_IMPORT_ROWS, MAX_INVENTORY_SOURCE_COLUMNS, parseInventorySpreadsheet, type WorkbookInspection } from "@/lib/inventory-transfer";
import { readBoundedXlsx, worksheetCsv } from "./purchase-xlsx";

export function decodeInventoryImportBytes(encoded: unknown, label: string) {
  if (typeof encoded !== "string" || !encoded || encoded.length > Math.ceil(MAX_CSV_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error("Choose a valid " + label + " that is 2 MB or smaller.");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > MAX_CSV_BYTES) throw new Error(label + " must be 2 MB or smaller.");
  return bytes;
}

export async function inspectInventoryWorkbook(encoded: unknown, requestedSheet?: unknown): Promise<WorkbookInspection> {
  const bytes = decodeInventoryImportBytes(encoded, "XLSX workbook");
  let workbookCells = 0;
  const workbook = await readBoundedXlsx(bytes, xml => {
    workbookCells += validateInventoryWorksheetXml(xml);
    if (workbookCells > MAX_INVENTORY_SOURCE_COLUMNS * (MAX_IMPORT_ROWS + 1) * 2) {
      throw new Error("The workbook contains too much data. Save just the inventory tab as CSV.");
    }
  });
  const populated = workbook.worksheets.filter(sheet => sheet.state === "visible" && sheet.actualRowCount > 0);
  const sheets = populated.map(sheet => ({ id: sheet.id, name: sheet.name }));
  if (!sheets.length) throw new Error("The workbook has no visible sheet with data.");
  if (requestedSheet === undefined && sheets.length > 1) return { sheets };
  const sheet = requestedSheet === undefined ? populated[0] : populated.find(item => item.id === requestedSheet);
  if (!sheet) throw new Error("Choose a visible worksheet from this workbook.");
  if (sheet.rowCount > MAX_IMPORT_ROWS + 1 || sheet.columnCount > MAX_INVENTORY_SOURCE_COLUMNS) {
    throw new Error("Choose a sheet with up to " + MAX_IMPORT_ROWS + " vehicle rows and " + MAX_INVENTORY_SOURCE_COLUMNS + " columns.");
  }
  const csv = worksheetCsv(sheet, MAX_CSV_BYTES);
  parseInventorySpreadsheet(csv, ",");
  return { sheets, sheetId: sheet.id, csv };
}

// Inspect every worksheet before ExcelJS materializes cells. Keep the existing purchase policy separate.
function validateInventoryWorksheetXml(xml: string) {
  if (/<(?:[\w.-]+:)?mergeCell(?=[\s/>])/i.test(xml)) {
    throw new Error("The workbook contains merged cells. Unmerge them or save the inventory tab as CSV.");
  }
  let cellCount = 0, rowCount = 0;
  for (const tag of xml.matchAll(/<(?:[\w.-]+:)?(row|c)(?=[\s/>])[^>]*>/gi)) {
    if (tag[1].toLowerCase() === "row" ? ++rowCount > MAX_IMPORT_ROWS + 1 : ++cellCount > (MAX_IMPORT_ROWS + 1) * MAX_INVENTORY_SOURCE_COLUMNS) {
      throw new Error("The workbook contains a worksheet with too many cells. Save the inventory tab as CSV.");
    }
    const address = /\sr\s*=\s*["']([A-Z]*)(\d+)["']/i.exec(tag[0]);
    if (!address) continue;
    const column = [...address[1].toUpperCase()].reduce((value, ch) => value * 26 + ch.charCodeAt(0) - 64, 0);
    if (column > MAX_INVENTORY_SOURCE_COLUMNS || Number(address[2]) > MAX_IMPORT_ROWS + 1) {
      throw new Error("A worksheet exceeds " + MAX_IMPORT_ROWS + " vehicle rows or " + MAX_INVENTORY_SOURCE_COLUMNS + " columns. Save just the inventory tab as CSV.");
    }
  }
  return cellCount;
}
