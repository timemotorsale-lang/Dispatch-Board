import { describe, expect, it } from "vitest";
import { decodeInventorySpreadsheetText, MAX_INVENTORY_SOURCE_COLUMNS, parseInventorySpreadsheet, prepareInventorySpreadsheet, inventoryCsv, mapInventoryCsv, parseInventoryCsv, suggestMapping } from "@/lib/inventory-transfer";

describe("inventory CSV transfers", () => {
  it("parses BOMs, quoted commas, newlines and leading zero stock numbers", () => {
    const csv = '\uFEFFVIN,Stock number,Model\r\n1HGCM82633A004352,00123,"Accord, EX\nSpecial"';
    const parsed = parseInventoryCsv(csv);
    const rows = mapInventoryCsv(csv, suggestMapping(parsed.headers));
    expect(rows).toEqual([{ vin: "1HGCM82633A004352", stockNumber: "00123", model: "Accord, EX\nSpecial" }]);
  });
  it("rejects malformed, duplicate-header, ragged, empty and oversized imports", () => {
    for (const csv of ['VIN,VIN\na,b', 'VIN,Model\na', 'VIN\n', 'VIN\n"unterminated', 'VIN\n' + Array(501).fill("x").join("\n")]) expect(() => parseInventoryCsv(csv)).toThrow();
    expect(() => parseInventoryCsv("a".repeat(2 * 1024 * 1024 + 1))).toThrow("2 MB");
  });
  it("requires identity mapping and rejects reused or absent source columns", () => {
    expect(() => mapInventoryCsv("VIN,Make\na,b", {})).toThrow("Map VIN");
    expect(() => mapInventoryCsv("VIN,Make\na,b", { vin: "VIN", make: "VIN" })).toThrow("once");
    expect(() => mapInventoryCsv("VIN,Make\na,b", { vin: "missing" })).toThrow("not found");
  });
  it("ignores unrecognized privileged fields", () => {
    expect(mapInventoryCsv("VIN,release,price\na,APPROVED,100", { vin: "VIN", release: "release" } as never)).toEqual([{ vin: "a" }]);
  });
  it("escapes spreadsheet formulas and round-trips commas and quotes", () => {
    const result = inventoryCsv(["Model", "Stock"], [['=HYPERLINK("bad")', "00123"], ["+cmd", "@cmd"], ["-cmd", "\tcmd"], ['Model, "EX"', "stock"]]);
    const parsed = parseInventoryCsv(result);
    expect(parsed.rows[0]).toEqual(['\'=HYPERLINK("bad")', "00123"]);
    expect(parsed.rows[1]).toEqual(["'+cmd", "'@cmd"]);
    expect(parsed.rows[2]).toEqual(["'-cmd", "'\tcmd"]);
    expect(parsed.rows[3]).toEqual(['Model, "EX"', "stock"]);
  });
});

describe("wide inventory spreadsheets", () => {
  it("maps 80-column CSV exports without importing unrelated fields or long ignored cells", () => {
    const headers = ["Vehicle VIN", "Stock #", "Model Year", ...Array.from({ length: 77 }, (_, i) => "Extra " + i)];
    const cells = ["1HGCM82633A004352", "00123", "2003", "x".repeat(900), ...Array(76).fill("other")];
    const csv = [headers.join(","), cells.join(",")].join("\n");
    const source = parseInventorySpreadsheet(csv);
    expect(source.headers).toHaveLength(80);
    expect(mapInventoryCsv(csv, suggestMapping(source.headers))).toEqual([{ vin: "1HGCM82633A004352", stockNumber: "00123", year: "2003" }]);
    expect(() => parseInventoryCsv(csv)).toThrow("60 columns");
  });

  it("accepts TSV, semicolon CSV and a single VIN column", () => {
    for (const separator of ["\t", ";"]) {
      const raw = "VIN" + separator + "Stock number\n1HGCM82633A004352" + separator + "00123";
      const { headers, delimiter } = parseInventorySpreadsheet(raw);
      expect(delimiter).toBe(separator);
      expect(mapInventoryCsv(raw, suggestMapping(headers))).toEqual([{ vin: "1HGCM82633A004352", stockNumber: "00123" }]);
    }
    expect(mapInventoryCsv("VIN\n1HGCM82633A004352", { vin: "VIN" })).toEqual([{ vin: "1HGCM82633A004352" }]);
  });

  it("does not auto-map ambiguous headings and lets staff choose the intended column explicitly", () => {
    const csv = "VIN,VIN,,Stock,Stock no\nabc,def,ignored,01,02";
    const { headers } = parseInventorySpreadsheet(csv);
    expect(headers).toEqual(["VIN", "VIN [column 2]", "Unnamed [column 3]", "Stock", "Stock no"]);
    expect(suggestMapping(headers)).toEqual({});
    expect(mapInventoryCsv(csv, { vin: "VIN [column 2]", stockNumber: "Stock" })).toEqual([{ vin: "def", stockNumber: "01" }]);
  });

  it("decodes UTF-16 BOMs and legacy Windows text exports", () => {
    expect(decodeInventorySpreadsheetText(new Uint8Array([0xff, 0xfe, 0x56, 0, 0x49, 0, 0x4e, 0]).buffer)).toBe("VIN");
    expect(decodeInventorySpreadsheetText(new Uint8Array([0x43, 0x61, 0x66, 0xe9]).buffer)).toBe("Caf\u00e9");
  });

  it("blocks ragged and oversized inputs rather than shifting source cells", () => {
    const count = MAX_INVENTORY_SOURCE_COLUMNS + 1;
    const tooWide = Array.from({ length: count }, (_, i) => "H" + i).join(",") + "\n" + Array(count).fill("x").join(",");
    expect(() => parseInventorySpreadsheet(tooWide)).toThrow("512 columns");
    expect(parseInventorySpreadsheet("VIN,Stock\na,01\nb").unevenRows).toBe(1);
    expect(() => parseInventorySpreadsheet("VIN,Stock\na,\"unterminated")).toThrow();
  });
});

it("excludes every uneven row even when excess cells are empty and keeps source row numbers", () => {
  const raw = "VIN,Make,Model,Unused\r\n\r\nrow-1,Acme,Sedan\r\nrow-2\nrow-3,Acme, Motors,Sedan,\nrow-4,Acme,Sedan,";
  const rows = prepareInventorySpreadsheet(raw, { vin: "VIN", make: "Make", model: "Model" });
  expect(rows.map(row => row.row)).toEqual([3, 4, 5, 6]);
  expect(rows.map(row => Boolean(row.issue))).toEqual([true, true, true, false]);
  expect(rows[2].values).toEqual({});
  expect(rows[3].values).toEqual({ vin: "row-4", make: "Acme", model: "Sedan" });
});

it("honors TSV explicitly even when source text includes commas", () => {
  const raw = "VIN\tStock\tNotes, continued, section\n1HGCM82633A004352\t00123\tNotes, text, more";
  const parsed = parseInventorySpreadsheet(raw, "\t");
  expect(parsed.headers).toEqual(["VIN", "Stock", "Notes, continued, section"]);
  expect(mapInventoryCsv(raw, { vin: "VIN", stockNumber: "Stock" }, "\t")[0]).toMatchObject({ stockNumber: "00123" });
});
