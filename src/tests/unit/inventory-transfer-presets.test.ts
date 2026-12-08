import { describe, expect, it } from "vitest";
import { normalizeTransferPreset, applyImportTransferPreset } from "@/lib/inventory-transfer-presets";

describe("inventory transfer presets", () => {
  it("reuses a named source only when the spreadsheet headers still match", () => {
    const mapping = { vin: "VIN no", make: "Brand" };
    const preset = normalizeTransferPreset({ kind: "import", name: " Weekly   report ", headers: ["VIN no", "Brand", "Color"], mapping });
    if (preset.kind !== "import") throw new Error("Expected import preset.");
    expect(preset.name).toBe("Weekly report");
    expect(applyImportTransferPreset(preset, ["Color", "VIN no", "Brand"])).toEqual(mapping);
    expect(() => applyImportTransferPreset(preset, ["Color", "VIN", "Brand"])).toThrow("headings changed");
    expect(() => applyImportTransferPreset(preset, ["Color", "VIN no", "Brand", "Extra"])).toThrow("headings changed");
  });
  it("refuses duplicate input mappings and preserves output aliases and historical scope", () => {
    expect(() => normalizeTransferPreset({ kind: "import", name: "Weekly", headers: ["VIN"], mapping: { vin: "VIN", make: "VIN" } })).toThrow("unique source");
    expect(normalizeTransferPreset({ kind: "export", name: "Archive", columns: ["stockNumber"], aliases: { stockNumber: "Stock Code" }, format: "tsv", scope: "closed" }))
      .toEqual({ kind: "export", name: "Archive", columns: ["stockNumber"], aliases: { stockNumber: "Stock Code" }, format: "tsv", stage: "", scope: "closed" });
  });
});
