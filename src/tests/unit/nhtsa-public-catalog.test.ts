import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getNhtsaCatalogManifestStatus, getNhtsaPublicCatalog, loadNhtsaCatalogCoverageIndex, importNhtsaPublicCatalog, parseNhtsaCatalogRow } from "@/server/vehicle-identification/nhtsa-public-catalog";

const dirs: string[] = [];
const now = () => new Date("2026-12-23T15:00:00Z");
const vehicle = { make: " EXAMPLE ", model: "One", year: 2024, now };
function communication(overrides: Record<number, string> = {}) {
  const values = ["123456789", "", "20261220", "TSB-001", "20261201", "CAM-88", "Warranty Program / Extension", "EXAMPLE", "ONE", "2024", "ENGINE", "POWERTRAIN", "FUEL", "Example concern with DTC P0123."];
  for (const [key, value] of Object.entries(overrides)) values[Number(key)] = value;
  return values.join("\t");
}
function investigation(overrides: Record<number, string> = {}) {
  const values = ["PE26001", "EXAMPLE", "ONE", "2024", "FUEL", "Example Motors", "20260110", "", "", "Example investigation", "Source summary, not a confirmed defect."];
  for (const [key, value] of Object.entries(overrides)) values[Number(key)] = value;
  return values.join("\t");
}
async function fixture(lines: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "dispatch-nhtsa-test-"));
  dirs.push(dir);
  const input = join(dir, "input.tsv");
  const directory = join(dir, "catalog");
  await writeFile(input, lines.join("\r\n"), "utf8");
  return { input, directory };
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("operator-imported public NHTSA catalog", () => {
  it("uses the documented 14-field and 11-field layout and excludes unknown model-year rows", () => {
    expect(parseNhtsaCatalogRow("communications", communication())).toMatchObject({ year: 2024, make: "EXAMPLE", model: "ONE", item: { id: "123456789", bulletinNumber: "TSB-001", type: "Warranty Program / Extension", publicationDate: "2026-12-01", component: "ENGINE", system: "POWERTRAIN", subsystem: "FUEL", campaignNumber: "CAM-88" } });
    expect(parseNhtsaCatalogRow("investigations", investigation())).toMatchObject({ item: { id: "PE26001", openedDate: "2026-01-10", closedDate: null, title: "Example investigation" } });
    expect(parseNhtsaCatalogRow("communications", communication({ 9: "9999" }))).toBeNull();
    expect(() => parseNhtsaCatalogRow("communications", "wrong\tlayout")).toThrow("Unsupported");
    expect(parseNhtsaCatalogRow("communications", communication({ 4: "20260231" }))?.item).toMatchObject({ publicationDate: null });
  });
  it("persists separate catalogs, deduplicates components and excludes other models or years", async () => {
    const { input, directory } = await fixture([communication(), communication({ 10: "ELECTRICAL" }), communication({ 8: "ONE PLUS" }), communication({ 9: "2023" })]);
    const manifest = await importNhtsaPublicCatalog({ kind: "communications", files: [input], directory, sourceAsOf: "2026-12-22", now });
    expect(manifest).toMatchObject({ totalRows: 4, uniqueRecords: 3 });
    expect(manifest.files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    await writeFile(input, investigation());
    await importNhtsaPublicCatalog({ kind: "investigations", files: [input], directory, sourceAsOf: "2026-12-22", now });
    const result = await getNhtsaPublicCatalog({ ...vehicle, directory, search: "P0123" });
    expect(result.manufacturerCommunications).toMatchObject({ status: "AVAILABLE", sourceAsOf: "2026-12-22", totalMatches: 1, items: [{ component: "ENGINE; ELECTRICAL" }] });
    expect(result.investigations.totalMatches).toBe(0);
    const reopened = await getNhtsaPublicCatalog({ ...vehicle, directory });
    expect(reopened.investigations).toMatchObject({ status: "AVAILABLE", totalMatches: 1 });
    expect(reopened.manufacturerCommunications.coverage).toContain("not complete coverage");
  });
  it("queries only the confirmed variant across both catalogs and preserves keyword matching", async () => {
    const identity = { make: "Honda", model: "Clarity", year: 2018, now };
    const variants = ["CLARITY PLUG-IN HYBRID", "CLARITY ELECTRIC", "CLARITY FUEL CELL"];
    const { input, directory } = await fixture(variants.map((model, i) => communication({ 0: String(123456781 + i), 7: "HONDA", 8: model, 9: "2018", 13: i === 0 ? "Battery P0A7F" : "Unrelated variant" })));
    await importNhtsaPublicCatalog({ kind: "communications", files: [input], directory, sourceAsOf: "2026-12-22", now });
    await writeFile(input, variants.map((model, i) => investigation({ 0: `PE2600${i + 1}`, 1: "HONDA", 2: model, 3: "2018" })).join("\n"));
    await importNhtsaPublicCatalog({ kind: "investigations", files: [input], directory, sourceAsOf: "2026-12-22", now });
    const generic = await getNhtsaPublicCatalog({ ...identity, directory });
    expect(generic.modelMatch.status).toBe("CONFIRM_VARIANT");
    expect(generic.manufacturerCommunications.totalMatches).toBe(0);
    const selected = await getNhtsaPublicCatalog({ ...identity, directory, verifiedConfiguration: "PHEV" });
    expect(selected.manufacturerCommunications.items.map(item => item.id)).toEqual(["123456781"]);
    expect(selected.investigations.items.map(item => item.id)).toEqual(["PE26001"]);
    const searched = await getNhtsaPublicCatalog({ ...identity, directory, catalogVariant: "PHEV", search: "P0A7F" });
    expect(searched.manufacturerCommunications.totalMatches).toBe(1);
    expect(searched.investigations.totalMatches).toBe(0);
    const electric = await getNhtsaPublicCatalog({ ...identity, directory, catalogVariant: "BEV" });
    expect(electric.manufacturerCommunications.items.map(item => item.id)).toEqual(["123456782"]);
  });
  it("distinguishes unimported, stale, and legitimately empty results", async () => {
    const { input, directory } = await fixture([communication()]);
    expect((await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications).toMatchObject({ status: "NOT_IMPORTED", totalMatches: null });
    await importNhtsaPublicCatalog({ kind: "communications", files: [input], directory, sourceAsOf: "2026-01-01", now });
    expect((await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications).toMatchObject({ status: "STALE", totalMatches: 1 });
    expect((await getNhtsaPublicCatalog({ ...vehicle, year: 2025, directory })).manufacturerCommunications).toMatchObject({ status: "STALE", totalMatches: 0 });
  });
  it("keeps the previous generation published if validation fails and reports a missing shard as unavailable", async () => {
    const { input, directory } = await fixture([communication()]);
    const manifest = await importNhtsaPublicCatalog({ kind: "communications", files: [input], directory, sourceAsOf: "2026-12-22", now });
    const published = await readFile(join(directory, "communications.json"), "utf8");
    await writeFile(input, "bad\tdata");
    await expect(importNhtsaPublicCatalog({ kind: "communications", files: [input], directory, sourceAsOf: "2026-12-23", now })).rejects.toThrow("Unsupported");
    expect(await readFile(join(directory, "communications.json"), "utf8")).toBe(published);
    expect((await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications.totalMatches).toBe(1);
    await rm(join(directory, manifest.generation, `${manifest.shards[0]}.json`));
    expect((await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications).toMatchObject({ status: "UNAVAILABLE", totalMatches: null });
    await writeFile(join(directory, manifest.generation, `${manifest.shards[0]}.json`), JSON.stringify([{ unexpected: true }]));
    expect((await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications).toMatchObject({ status: "UNAVAILABLE", totalMatches: null });
  });
  it("reports manifest metadata and skips an unchanged complete archive generation", async () => {
    const { input, directory } = await fixture([communication()]);
    const options = { kind: "communications" as const, files: [input], directory, sourceAsOf: "2026-12-22", now, skipUnchanged: true };
    expect(await getNhtsaCatalogManifestStatus("communications", directory, now)).toMatchObject({ status: "NOT_IMPORTED", uniqueRecords: null });
    const first = await importNhtsaPublicCatalog(options);
    expect(await getNhtsaCatalogManifestStatus("communications", directory, now)).toMatchObject({ status: "AVAILABLE", uniqueRecords: 1, generation: first.generation });
    const second = await importNhtsaPublicCatalog(options);
    expect(second.generation).toBe(first.generation);
    await writeFile(join(directory, first.generation, `${first.shards[0]}.json`), "invalid");
    const repaired = await importNhtsaPublicCatalog(options);
    expect(repaired.generation).not.toBe(first.generation);
    await writeFile(input, communication({ 13: "New summary" }));
    expect((await importNhtsaPublicCatalog(options)).generation).not.toBe(repaired.generation);
  });
  it("reads old make/year catalogs and rejects a wrong-model entry in a v2 shard", async () => {
    const { input, directory } = await fixture([communication()]);
    const manifest = await importNhtsaPublicCatalog({ kind: "communications", files: [input], directory, sourceAsOf: "2026-12-22", now });
    const shard = join(directory, manifest.generation, `${manifest.shards[0]}.json`);
    const row = parseNhtsaCatalogRow("communications", communication())!;
    await writeFile(shard, JSON.stringify([{ ...row, model: "OTHER" }]));
    expect((await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications.status).toBe("UNAVAILABLE");
    const legacyKey = createHash("sha256").update("EXAMPLE\0" + "2024").digest("hex");
    await writeFile(join(directory, manifest.generation, `${legacyKey}.json`), JSON.stringify([row, { ...row, model: "OTHER" }]));
    await writeFile(join(directory, "communications.json"), JSON.stringify({ ...manifest, version: 1, shards: [legacyKey] }));
    expect((await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications).toMatchObject({ status: "AVAILABLE", totalMatches: 1 });
  });
  it("rejects an oversized unterminated input row without replacing the prior generation", async () => {
    const { input, directory } = await fixture([communication()]);
    const options = { kind: "communications" as const, files: [input], directory, sourceAsOf: "2026-12-22", now };
    const manifest = await importNhtsaPublicCatalog(options);
    await writeFile(input, "X".repeat(200_000));
    await expect(importNhtsaPublicCatalog(options)).rejects.toThrow("row limits");
    expect((await getNhtsaCatalogManifestStatus("communications", directory, now)).generation).toBe(manifest.generation);
  });
  it("reports total matches separately from the bounded list", async () => {
    const { input, directory } = await fixture(Array.from({ length: 55 }, (_, i) => communication({ 0: String(100000000 + i) })));
    await importNhtsaPublicCatalog({ kind: "communications", files: [input], directory, sourceAsOf: "2026-12-22", now });
    const result = (await getNhtsaPublicCatalog({ ...vehicle, directory })).manufacturerCommunications;
    expect(result).toMatchObject({ status: "AVAILABLE", totalMatches: 55, truncated: true });
    expect(result.items).toHaveLength(50);
  });
});

it("reports fast exact model index membership without treating unavailable sources as zero", async () => {
  const { input, directory } = await fixture([communication()]);
  await importNhtsaPublicCatalog({ kind:"communications", files:[input], sourceAsOf:"2026-12-20", directory, now });
  const index=await loadNhtsaCatalogCoverageIndex(directory,now());
  expect(index.available).toBe(false);
  expect(index.sources.communications).toMatchObject({status:"AVAILABLE",sourceAsOf:"2026-12-20"});
  expect(index.sources.investigations).toEqual({status:"UNAVAILABLE",sourceAsOf:null,importedAt:null,generation:null});
  expect(index.match(vehicle)).toEqual({communications:true,investigations:null});
  expect(index.match({...vehicle,model:"OTHER"})).toEqual({communications:false,investigations:null});
  const stale=await loadNhtsaCatalogCoverageIndex(directory,new Date("2027-02-01"));
  expect(stale.stale).toBe(true);
});
