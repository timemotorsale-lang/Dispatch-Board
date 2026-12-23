import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getNhtsaPublicCatalog } from "@/server/vehicle-identification/nhtsa-public-catalog";
import { discoverNhtsaSyncArchives, extractNhtsaFlatFile, extractNhtsaFlatFileToPath, synchronizeNhtsaCatalog } from "@/server/vehicle-identification/nhtsa-sync-download";

const now = () => new Date("2026-12-23T15:00:00Z");
const base = "https://static.nhtsa.gov/odi/ffdd";
const names = ["TSBS_RECEIVED_2010-2014.zip", "TSBS_RECEIVED_2015-2019.zip", "TSBS_RECEIVED_2020-2024.zip", "TSBS_RECEIVED_2025-2026.zip"];
function row(name: string, folder = "tsbs", date = "12/23/2026 06:05:05 AM ET", href = `${base}/${folder}/${name}`) {
  return `<tr><td><a href="${href}">${name}</a></td><td>4 MB</td><td>${date}</td></tr>`;
}
function listing(rows: string[] = names.map(name => row(name))) { return `<table><tbody>${rows.join("")}</tbody></table>`; }
function communication(n = 123456789) {
  return [String(n), "", "20261220", "TSB-1", "20261201", "", "Bulletin", "EXAMPLE", "ONE", "2024", "ENGINE", "POWERTRAIN", "FUEL", "Example concern DTC P0123."].join("\t");
}
function investigation() {
  return ["PE26001", "EXAMPLE", "ONE", "2024", "FUEL", "Example Motors", "20260110", "", "", "Example investigation", "Source summary."].join("\t");
}
function zip(name: string, text: string) { return Buffer.from(zipSync({ [name]: strToU8(text) })); }
/** Match the data-descriptor layout of actual NHTSA archives, using a tiny fixture. */
function descriptorZip(name: string, text: string) {
  const original = zip(name, text);
  const end = original.length - 22;
  const central = original.readUInt32LE(end + 16);
  const descriptor = Buffer.alloc(16);
  descriptor.writeUInt32LE(0x08074b50, 0);
  descriptor.writeUInt32LE(original.readUInt32LE(central + 16), 4);
  descriptor.writeUInt32LE(original.readUInt32LE(central + 20), 8);
  descriptor.writeUInt32LE(original.readUInt32LE(central + 24), 12);
  original.writeUInt16LE(original.readUInt16LE(6) | 8, 6);
  original.writeUInt16LE(original.readUInt16LE(central + 8) | 8, central + 8);
  original.fill(0, 14, 26);
  original.writeUInt32LE(central + descriptor.length, end + 16);
  return Buffer.concat([original.subarray(0, central), descriptor, original.subarray(central)]);
}
function response(data: string | Buffer) { return new Response(typeof data === "string" ? data : new Uint8Array(data)); }
const dirs: string[] = [];
async function directory() {
  const dir = await mkdtemp(join(resolve(tmpdir()), "dispatch-nhtsa-sync-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) if (dirname(resolve(dir)) === resolve(tmpdir())) await rm(dir, { recursive: true, force: true });
});

describe("official archive discovery", () => {
  it("requires all current ranges and excludes CSV and overlapping historical snapshots", () => {
    const result = discoverNhtsaSyncArchives(listing([...names.map(name => row(name)), row("TSBS_RECEIVED_2025-2025.zip"), row("MFR_COMMS_RECEIVED_2025-2026.zip")]), "communications", now());
    expect(result.map(archive => archive.name)).toEqual(names);
    expect(result.every(archive => archive.updatedOn === "2026-12-23")).toBe(true);
    expect(discoverNhtsaSyncArchives(listing([row("FLAT_INV.zip", "inv")]), "investigations", now())).toEqual([{ name: "FLAT_INV.zip", url: `${base}/inv/FLAT_INV.zip`, updatedOn: "2026-12-23" }]);
  });
  it("rejects missing, duplicate, future-dated or non-allowlisted source entries", () => {
    expect(() => discoverNhtsaSyncArchives(listing(names.slice(1).map(name => row(name))), "communications", now())).toThrow("incomplete");
    expect(() => discoverNhtsaSyncArchives(listing([...names.map(name => row(name)), row(names[0])]), "communications", now())).toThrow("Duplicate");
    expect(() => discoverNhtsaSyncArchives(listing([row("FLAT_INV.zip", "inv", "12/24/2026")]), "investigations", now())).toThrow("future");
    expect(() => discoverNhtsaSyncArchives(listing([row("FLAT_INV.zip", "inv", "12/23/2026", "http://127.0.0.1/admin")]), "investigations", now())).toThrow("destination");
  });
});

describe("bounded ZIP validation", () => {
  it("extracts valid compressed and stored archives with checksum verification", () => {
    expect(extractNhtsaFlatFile(zip("FLAT_INV.txt", investigation())).toString()).toEqual(investigation());
    expect(extractNhtsaFlatFile(Buffer.from(zipSync({ "data.tsv": strToU8(investigation()) }, { level: 0 }))).toString()).toEqual(investigation());
  });
  it("streams the actual NHTSA data-descriptor ZIP layout and validates its bounds and integrity", async () => {
    const dir = await directory();
    const file = join(dir, "expanded.tsv");
    const text = investigation().repeat(4096); // more than one inflate chunk
    const archive = descriptorZip("FLAT_INV.txt", text);
    expect(await extractNhtsaFlatFileToPath(archive, file)).toBe(Buffer.byteLength(text));
    expect(await readFile(file, "utf8")).toBe(text);
    await expect(extractNhtsaFlatFileToPath(archive, file)).rejects.toThrow("valid single");
    expect(await readFile(file, "utf8")).toBe(text);
    await expect(extractNhtsaFlatFileToPath(archive, join(dir, "over.tsv"), 2)).rejects.toThrow("valid single");
    const corrupt = Buffer.from(archive);
    const central = corrupt.readUInt32LE(corrupt.length - 22 + 16);
    corrupt[central - 12] ^= 0xff;
    await expect(extractNhtsaFlatFileToPath(corrupt, join(dir, "bad.tsv"))).rejects.toThrow("valid single");
  });
  it("rejects path traversal, multiple files, corruption, oversized content and non-archives", () => {
    expect(() => extractNhtsaFlatFile(zip("../escape.txt", "data"))).toThrow("valid single");
    expect(() => extractNhtsaFlatFile(Buffer.from(zipSync({ "one.txt": strToU8("one"), "two.txt": strToU8("two") })))).toThrow("valid single");
    expect(() => extractNhtsaFlatFile(zip("data.txt", "data"), 2)).toThrow("valid single");
    expect(() => extractNhtsaFlatFile(Buffer.from("<html>not a ZIP</html>"))).toThrow("valid single");
    const corrupt = Buffer.from(zipSync({ "data.txt": strToU8("data") }, { level: 0 }));
    const dataStart = 30 + corrupt.readUInt16LE(26) + corrupt.readUInt16LE(28);
    corrupt[dataStart] ^= 0xff;
    expect(() => extractNhtsaFlatFile(corrupt)).toThrow("valid single");
  });
});

describe("automated NHTSA import", () => {
  it("discovers, downloads, validates and publishes both catalogs with conservative source date", async () => {
    const dir = await directory();
    const html = listing([...names.map((name, i) => row(name, "tsbs", i === 0 ? "12/20/2026" : "12/23/2026")), row("FLAT_INV.zip", "inv")]);
    const mocked = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://www.nhtsa.gov/nhtsa-datasets-and-apis") return response(html);
      if (url.endsWith("FLAT_INV.zip")) return response(zip("FLAT_INV.txt", investigation()));
      const i = names.findIndex(name => url.endsWith(name));
      return i === -1 ? new Response("unexpected", { status: 404 }) : response(zip("FLAT_TSBS.txt", communication(123456789 + i)));
    });
    const a = await synchronizeNhtsaCatalog("communications", dir, { fetcher: mocked, now });
    const b = await synchronizeNhtsaCatalog("investigations", dir, { fetcher: mocked, now });
    expect(a).toMatchObject({ sourceAsOf: "2026-12-20", uniqueRecords: 4 });
    expect(b).toMatchObject({ sourceAsOf: "2026-12-23", uniqueRecords: 1 });
    expect(mocked).toHaveBeenCalledTimes(7);
    expect(mocked.mock.calls.map(call => String(call[0])).every(url => url.startsWith("https://www.nhtsa.gov/") || url.startsWith(base))).toBe(true);
    const result = await getNhtsaPublicCatalog({ make: "EXAMPLE", model: "ONE", year: 2024, directory: dir, now });
    expect(result.manufacturerCommunications.totalMatches).toBe(4);
    expect(result.investigations.totalMatches).toBe(1);
    const repeat = await synchronizeNhtsaCatalog("investigations", dir, { fetcher: mocked, now });
    expect(repeat.generation).toBe(b.generation);
  });
  it("does not publish partial archives or replace the prior catalog on failed download, schema or ZIP validation", async () => {
    const dir = await directory();
    const html = listing([row("FLAT_INV.zip", "inv")]);
    const makeFetcher = (body: string | Buffer) => vi.fn(async (input: string | URL | Request) => response(String(input).includes("www.nhtsa.gov") ? html : body));
    await synchronizeNhtsaCatalog("investigations", dir, { fetcher: makeFetcher(zip("data.tsv", investigation())), now });
    const previous = await readFile(join(dir, "investigations.json"), "utf8");
    await expect(synchronizeNhtsaCatalog("investigations", dir, { fetcher: makeFetcher("<html>server error page</html>"), now })).rejects.toThrow("valid single");
    await expect(synchronizeNhtsaCatalog("investigations", dir, { fetcher: makeFetcher(zip("data.tsv", "bad\tlayout")), now })).rejects.toThrow("Unsupported");
    expect(await readFile(join(dir, "investigations.json"), "utf8")).toBe(previous);
    const partial = vi.fn(async (input: string | URL | Request) => String(input).includes("www.nhtsa.gov") ? response(listing()) : String(input).endsWith(names[3]) ? new Response("server error", { status: 503 }) : response(zip("data.tsv", communication())));
    await expect(synchronizeNhtsaCatalog("communications", dir, { fetcher: partial, now })).rejects.toThrow("download failed");
    await expect(readFile(join(dir, "communications.json"), "utf8")).rejects.toThrow();
  });
  it("rejects oversized advertised data before import", async () => {
    const dir = await directory();
    const mocked = vi.fn(async () => new Response("x", { headers: { "content-length": String(5 * 1024 * 1024) } }));
    await expect(synchronizeNhtsaCatalog("investigations", dir, { fetcher: mocked, now })).rejects.toThrow("download limits");
    await expect(readFile(join(dir, "investigations.json"), "utf8")).rejects.toThrow();
  });
});
