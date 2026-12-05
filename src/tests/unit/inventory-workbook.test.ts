import ExcelJS from "exceljs";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { mapInventoryCsv, parseInventorySpreadsheet, suggestMapping } from "@/lib/inventory-transfer";
import { inspectInventoryWorkbook } from "@/server/inventory-transfer/inventory-workbook";

async function encode(book: ExcelJS.Workbook) {
  return Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
}

describe("inventory XLSX inspection", () => {
  it("requires explicit selection of a visible worksheet and preserves fixed-width stock values", async () => {
    const book = new ExcelJS.Workbook();
    const cover = book.addWorksheet("Instructions");
    cover.addRow(["Instructions"]);
    const inventory = book.addWorksheet("Inventory");
    inventory.addRow(["Vehicle VIN", "Stock number", ...Array.from({ length: 78 }, (_, i) => "Field " + i)]);
    inventory.addRow(["1HGCM82633A004352", 123, ...Array(78).fill("x")]);
    inventory.getCell("B2").numFmt = "00000";
    const hidden = book.addWorksheet("Private", { state: "hidden" });
    hidden.addRow(["PIN"]);
    hidden.addRow(["do not ingest"]);
    const source = await encode(book);
    expect(await inspectInventoryWorkbook(source)).toEqual({ sheets: [{ id: cover.id, name: "Instructions" }, { id: inventory.id, name: "Inventory" }] });
    await expect(inspectInventoryWorkbook(source, hidden.id)).rejects.toThrow("visible worksheet");
    const result = await inspectInventoryWorkbook(source, inventory.id);
    expect(result.sheetId).toBe(inventory.id);
    const headers = parseInventorySpreadsheet(result.csv!).headers;
    expect(headers).toHaveLength(80);
    expect(mapInventoryCsv(result.csv!, suggestMapping(headers))).toEqual([{ vin: "1HGCM82633A004352", stockNumber: "00123" }]);
  });

  it("stops expanding repeated shared strings at the normalized byte limit", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Inventory");
    sheet.addRow(["VIN", "Notes"]);
    for (let row = 0; row < 100; row++) sheet.addRow(["1HGCM82633A004352", "é".repeat(12000)]);
    await expect(inspectInventoryWorkbook(await encode(book))).rejects.toThrow("expands beyond");
  });

  it("rejects worksheet paths that ExcelJS would accept by substring", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Inventory").addRow(["VIN"]);
    const entries = unzipSync(Buffer.from(await encode(book), "base64"));
    entries["xl/worksheets/sheet2.xml.extra"] = entries["xl/worksheets/sheet1.xml"];
    const file = Buffer.from(zipSync(entries)).toString("base64");
    await expect(inspectInventoryWorkbook(file)).rejects.toThrow("unsupported worksheet path");
  });

  it("rejects merged cells before reading any sheet", async () => {
    const book = new ExcelJS.Workbook();
    const inventory = book.addWorksheet("Inventory");
    inventory.addRow(["VIN"]); inventory.addRow(["1HGCM82633A004352"]);
    const notes = book.addWorksheet("Notes", { state: "hidden" });
    notes.mergeCells("A1:B2");
    await expect(inspectInventoryWorkbook(await encode(book), inventory.id)).rejects.toThrow("merged cells");
  });

  it("rejects formulas and worksheets outside the allowable range before previewing", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Inventory");
    sheet.addRow(["VIN", "Stock"]);
    sheet.addRow(["1HGCM82633A004352", { formula: "1+1", result: 2 }]);
    await expect(inspectInventoryWorkbook(await encode(book))).rejects.toThrow("formulas");
    sheet.getRow(502).getCell(1).value = "VIN";
    await expect(inspectInventoryWorkbook(await encode(book))).rejects.toThrow("500");
    await expect(inspectInventoryWorkbook("not base64")).rejects.toThrow("valid XLSX");
  });
});
