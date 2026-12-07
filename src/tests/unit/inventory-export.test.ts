import { describe, expect, it } from "vitest";
import { normalizeExportOptions, serializeInventoryExport } from "@/lib/inventory-export";

describe("inventory export files", () => {
  it("supports custom mappings with machine-friendly JSON keys and keeps nulls and zeroes", () => {
    const options = normalizeExportOptions({ columns: ["stockNumber", "make", "year"], format: "json", aliases: { make: "brand" } });
    expect(options.headers).toEqual(["stockNumber", "brand", "year"]);
    expect(JSON.parse(serializeInventoryExport("json", options.headers, [["0012", null, 0]]))).toEqual([{ stockNumber: "0012", brand: null, year: 0 }]);
  });
  it("rejects invented fields, formula headings and duplicate mappings", () => {
    expect(() => normalizeExportOptions({ columns: ["make", "customerName"] })).toThrow("valid export columns");
    expect(() => normalizeExportOptions({ columns: ["make"], aliases: { make: "=DDE()" } })).toThrow("Custom headings");
    expect(() => normalizeExportOptions({ columns: ["make", "model"], aliases: { make: "MODEL" } })).toThrow("unique");
  });
  it("keeps spreadsheet delimiters and guards formula-like values", () => {
    expect(serializeInventoryExport("csv", ["Make", "Model"], [["=1+1", "Camry"]])).toContain("Make,Model");
    const tsv = serializeInventoryExport("tsv", ["Make", "Model"], [["=1+1", "Camry"]]);
    expect(tsv).toContain("Make\tModel");
    expect(tsv).toContain("'=1+1");
  });
});
