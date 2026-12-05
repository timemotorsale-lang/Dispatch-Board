import { Unzip, UnzipInflate } from "fflate";
import ExcelJS from "exceljs";
import Papa from "papaparse";
export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export async function readBoundedXlsx(bytes: Buffer, checkWorksheet?: (xml: string) => void) {
  if (bytes.length > 10 * 1024 * 1024 || bytes.subarray(0, 4).toString("hex") !== "504b0304") throw new Error("Invalid XLSX workbook.");
  let total = 0, entries = 0;
  const names = new Set<string>();
  let worksheetFailure: unknown;
  const unzip = new Unzip(file => {
    if (++entries > 200 || names.has(file.name) || /(?:^|\/)\.\.(?:\/|$)|^\/|\\|vbaProject|externalLinks/i.test(file.name) || (file.originalSize ?? 0) > 25 * 1024 * 1024) throw new Error("Workbook contains unsafe or oversized content.");
    names.add(file.name);
    // ExcelJS matches worksheet names by substring. Reject noncanonical matches before loading.
    const isWorksheet = /xl\/worksheets\/sheet\d+[.]xml/.test(file.name);
    if (checkWorksheet && isWorksheet && !/^xl\/worksheets\/sheet\d+[.]xml$/.test(file.name)) {
      throw new Error("The workbook contains an unsupported worksheet path. Save a fresh XLSX or CSV copy.");
    }
    const worksheet = checkWorksheet && isWorksheet ? [] as Buffer[] : null;
    file.ondata = (error, chunk, final) => {
      if (error) throw new Error("Invalid or encrypted workbook.");
      total += chunk.length;
      if (total > 25 * 1024 * 1024) { file.terminate(); throw new Error("Workbook expanded size exceeds 25 MB."); }
      if (worksheet) {
        worksheet.push(Buffer.from(chunk));
        if (final) {
          try { checkWorksheet?.(Buffer.concat(worksheet).toString("utf8")); }
          catch (error) { worksheetFailure = error; }
        }
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += 1024) {
    unzip.push(bytes.subarray(offset, offset + 1024), offset + 1024 >= bytes.length);
    if (worksheetFailure) throw worksheetFailure;
  }
  if (!names.has("xl/workbook.xml")) throw new Error("Choose an XLSX workbook.");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  return workbook;
}

export async function purchaseXlsxCsv(bytes: Buffer) {
  const workbook = await readBoundedXlsx(bytes);
  const sheets = workbook.worksheets.filter(sheet => sheet.actualRowCount > 0);
  if (sheets.length !== 1) throw new Error("Workbook must contain exactly one populated sheet. Export each sheet separately.");
  const sheet = sheets[0];
  if (sheet.rowCount > 501 || sheet.columnCount > 60) throw new Error("Workbook exceeds 500 data rows or 60 columns.");
  return worksheetCsv(sheet);
}

export function worksheetCsv(sheet: ExcelJS.Worksheet, maxBytes = Infinity) {
  const rows: string[] = [];
  let usedBytes = 0;
  const tooLarge = () => new Error("This worksheet expands beyond the 2 MB spreadsheet limit. Choose a smaller worksheet.");
  for (let number = 1; number <= sheet.rowCount; number++) {
    const row = sheet.getRow(number), values: string[] = [];
    const delimiterBytes = (number > 1 ? 2 : 0) + Math.max(0, sheet.columnCount - 1);
    let minimumBytes = usedBytes + delimiterBytes;
    for (let column = 1; column <= sheet.columnCount; column++) {
      const cell = row.getCell(column);
      if (cell.type === ExcelJS.ValueType.Formula || cell.type === ExcelJS.ValueType.Error) throw new Error("Workbook formulas and error cells must be replaced with reviewed values.");
      const value = cell.value instanceof Date ? cell.value.toISOString().slice(0, 10)
        : typeof cell.value === "number" && /^0+$/.test(cell.numFmt) ? String(cell.value).padStart(cell.numFmt.length, "0")
          : cell.text;
      minimumBytes += Buffer.byteLength(value);
      if (minimumBytes > maxBytes) throw tooLarge();
      values.push(value);
    }
    const csvRow = Papa.unparse([values]);
    usedBytes += (number > 1 ? 2 : 0) + Buffer.byteLength(csvRow);
    if (usedBytes > maxBytes) throw tooLarge();
    rows.push(csvRow);
  }
  return rows.join("\r\n");
}
