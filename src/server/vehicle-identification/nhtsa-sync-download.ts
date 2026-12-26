import { mkdtemp, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { crc32, createInflateRaw, inflateRawSync } from "node:zlib";
import { importNhtsaPublicCatalog, isNhtsaCatalogReadOnly, type NhtsaCatalogKind } from "./nhtsa-public-catalog";

const LISTING_URL = "https://www.nhtsa.gov/nhtsa-datasets-and-apis";
const BASE = "https://static.nhtsa.gov/odi/ffdd";
const MAX_LISTING = 4 * 1024 * 1024;
const MAX_ZIP = 100 * 1024 * 1024;
// Official December 2026 archives include single TSVs approaching 900 MB.
// Keep the compressed input bounded and stream expanded bytes to staging instead of RAM.
const MAX_EXPANDED = 4 * 1024 * 1024 * 1024;
const MAX_FILE = 1536 * 1024 * 1024;
const MAX_BUFFERED_FILE = 250 * 1024 * 1024;

export type NhtsaSyncArchive = { name: string; url: string; updatedOn: string };

function requiredNames(kind: NhtsaCatalogKind, year: number) {
  if (kind === "investigations") return ["FLAT_INV.zip"];
  if (kind !== "communications") throw new Error("Unknown NHTSA catalog.");
  if (year < 2010 || year > 2100) throw new Error("Unsupported NHTSA coverage year.");
  const names: string[] = [];
  for (let start = 2010; start <= year; start += 5) names.push(`TSBS_RECEIVED_${start}-${Math.min(start + 4, year)}.zip`);
  if (names.length > 20) throw new Error("NHTSA coverage exceeds the bounded catalog import.");
  return names;
}

function textContent(value: string) {
  return value.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/\s+/g, " ").trim();
}

function listingDate(cells: string[], now: Date) {
  const match = textContent(cells.at(-1) ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+\d{1,2}:\d{2}:\d{2}\s+(?:AM|PM)\s+ET)?$/i);
  if (!match) throw new Error("NHTSA archive update date could not be verified.");
  const [, month, day, year] = match;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const time = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(time.getTime()) || time.toISOString().slice(0, 10) !== iso || iso > now.toISOString().slice(0, 10)) throw new Error("NHTSA archive update date is invalid or future dated.");
  return iso;
}

/** Only current, documented NHTSA flat files are accepted. Require every archive in the
 * configured coverage; neither older overlapping ranges nor simplified MFR CSVs are used. */
export function discoverNhtsaSyncArchives(html: string, kind: NhtsaCatalogKind, now = new Date()): NhtsaSyncArchive[] {
  const required = requiredNames(kind, now.getUTCFullYear());
  const found = new Map<string, NhtsaSyncArchive>();
  const folder = kind === "communications" ? "tsbs" : "inv";
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td\s*>/gi)].map(match => match[1]);
    if (cells.length < 3) continue;
    const name = textContent(cells[0]);
    if (!required.includes(name)) continue;
    const href = cells[0].match(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/i);
    const url = `${BASE}/${folder}/${name}`;
    let resolved: string | null = null;
    try { if (href) resolved = new URL(href[1] ?? href[2], LISTING_URL).href; } catch { /* Invalid href is rejected below. */ }
    if (resolved !== url) throw new Error("Unexpected NHTSA archive download destination.");
    if (found.has(name)) throw new Error("Duplicate NHTSA archive in official listing.");
    found.set(name, { name, url, updatedOn: listingDate(cells, now) });
  }
  const missing = required.filter(name => !found.has(name));
  if (missing.length) throw new Error(`Official NHTSA listing is incomplete: missing ${missing.join(", ")}.`);
  return required.map(name => found.get(name)!);
}

async function fetchBounded(fetcher: typeof fetch, url: string, limit: number, accept: string) {
  const response = await fetcher(url, { redirect: "error", cache: "no-store", credentials: "omit", headers: { accept }, signal: AbortSignal.timeout(120_000) }).catch(() => { throw new Error("Official NHTSA source download failed."); });
  if (!response.ok || response.redirected || (response.url && response.url !== url) || !response.body) throw new Error("Official NHTSA source download failed.");
  const contentLength = response.headers.get("content-length");
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > limit)) { await response.body.cancel(); throw new Error("NHTSA response exceeds safe download limits."); }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) { await reader.cancel(); throw new Error("NHTSA response exceeds safe download limits."); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  if (!length) throw new Error("NHTSA returned an empty response.");
  return Buffer.concat(chunks, length);
}

function invalidZip(): never { throw new Error("NHTSA archive is not a valid single flat-file ZIP."); }

/** Parse the single central-directory entry rather than trusting paths or local-header sizes.
 * Only the documented one data file is expanded; no path from the archive reaches the filesystem.
 * Reject multi-disk, ZIP64, encrypted entries, directory paths and checksum/length mismatches. */
function inspectFlatFile(archive: Buffer, limit: number) {
  if (archive.length < 22) invalidZip();
  let end = -1;
  for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65_557); offset--) {
    if (archive.readUInt32LE(offset) === 0x06054b50 && offset + 22 + archive.readUInt16LE(offset + 20) === archive.length) { end = offset; break; }
  }
  if (end < 0 || archive.readUInt16LE(end + 4) !== 0 || archive.readUInt16LE(end + 6) !== 0 || archive.readUInt16LE(end + 8) !== 1 || archive.readUInt16LE(end + 10) !== 1) invalidZip();
  const centralSize = archive.readUInt32LE(end + 12), central = archive.readUInt32LE(end + 16);
  if (centralSize < 46 || central + centralSize !== end || archive.readUInt32LE(central) !== 0x02014b50) invalidZip();
  const flags = archive.readUInt16LE(central + 8), method = archive.readUInt16LE(central + 10);
  const checksum = archive.readUInt32LE(central + 16), packed = archive.readUInt32LE(central + 20), expanded = archive.readUInt32LE(central + 24);
  const nameLength = archive.readUInt16LE(central + 28), extraLength = archive.readUInt16LE(central + 30), commentLength = archive.readUInt16LE(central + 32);
  const disk = archive.readUInt16LE(central + 34), local = archive.readUInt32LE(central + 42);
  if (disk !== 0 || (flags & ~0x080e) !== 0 || ![0, 8].includes(method) || !expanded || expanded > limit || !packed || 46 + nameLength + extraLength + commentLength !== centralSize || local + 30 > central) invalidZip();
  const name = archive.toString("utf8", central + 46, central + 46 + nameLength);
  if (!/^[A-Za-z0-9_.-]{1,150}\.(?:txt|tsv|lst)$/i.test(name) || name.includes("..")) invalidZip();
  if (archive.readUInt32LE(local) !== 0x04034b50 || archive.readUInt16LE(local + 6) !== flags || archive.readUInt16LE(local + 8) !== method) invalidZip();
  const localNameLength = archive.readUInt16LE(local + 26), localExtraLength = archive.readUInt16LE(local + 28);
  const data = local + 30 + localNameLength + localExtraLength;
  if (data + packed > central || archive.toString("utf8", local + 30, local + 30 + localNameLength) !== name) invalidZip();
  const dataEnd = data + packed;
  // NHTSA's actual streaming ZIPs use a conventional 16-byte data descriptor.
  // Also accept the standard 12-byte unsigned variant, but never trust either over the central record.
  if (flags & 8) {
    const descriptorSize = central - dataEnd;
    if (descriptorSize !== 12 && descriptorSize !== 16) invalidZip();
    const offset = dataEnd + (descriptorSize === 16 ? 4 : 0);
    if (descriptorSize === 16 && archive.readUInt32LE(dataEnd) !== 0x08074b50) invalidZip();
    if (archive.readUInt32LE(offset) !== checksum || archive.readUInt32LE(offset + 4) !== packed || archive.readUInt32LE(offset + 8) !== expanded) invalidZip();
  } else if (dataEnd !== central || archive.readUInt32LE(local + 14) !== checksum || archive.readUInt32LE(local + 18) !== packed || archive.readUInt32LE(local + 22) !== expanded) invalidZip();
  return { payload: archive.subarray(data, dataEnd), method, checksum, expanded };
}

/** Small buffered extraction helper retained for tests and manual validation. */
export function extractNhtsaFlatFile(archive: Buffer, limit = MAX_BUFFERED_FILE) {
  const { payload, method, checksum, expanded } = inspectFlatFile(archive, Math.min(limit, MAX_BUFFERED_FILE));
  let content: Buffer;
  try { content = method === 0 ? payload : inflateRawSync(payload, { maxOutputLength: limit }); }
  catch { return invalidZip(); }
  if (content.length !== expanded || crc32(content) !== checksum) invalidZip();
  return content;
}

/** Expand into the caller's newly-created isolated staging destination. The zip's
 * internal filename never determines a filesystem path. Enforce the exact
 * declared length, per-file cap and incremental CRC32 before allowing import. */
export async function extractNhtsaFlatFileToPath(archive: Buffer, destination: string, limit = MAX_FILE): Promise<number> {
  const { payload, method, checksum, expanded } = inspectFlatFile(archive, Math.min(limit, MAX_FILE));
  let length = 0, crc = 0;
  const check = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    length += chunk.byteLength;
    if (length > expanded || length > limit) {
      callback(new Error("NHTSA archive is not a valid single flat-file ZIP."));
      return;
    }
    crc = crc32(chunk, crc);
    callback(null, chunk);
  } });
  const source = Readable.from((function* () {
    for (let offset = 0; offset < payload.length; offset += 64 * 1024) yield payload.subarray(offset, offset + 64 * 1024);
  })());
  const output = createWriteStream(destination, { flags: "wx" });
  try {
    if (method === 8) await pipeline(source, createInflateRaw(), check, output);
    else await pipeline(source, check, output);
  } catch { return invalidZip(); }
  if (length !== expanded || crc !== checksum) invalidZip();
  return length;
}

export async function synchronizeNhtsaCatalog(kind: NhtsaCatalogKind, directory: string, options: { fetcher?: typeof fetch; now?: () => Date } = {}) {
  if (isNhtsaCatalogReadOnly()) throw new Error("NHTSA catalog is read-only in this review environment.");
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? (() => new Date());
  const listing = await fetchBounded(fetcher, LISTING_URL, MAX_LISTING, "text/html");
  const archives = discoverNhtsaSyncArchives(listing.toString("utf8"), kind, now());
  // Earliest update across the required set gives a conservative, attributable coverage date.
  const sourceAsOf = archives.map(archive => archive.updatedOn).sort()[0];
  const stagingRoot = resolve(tmpdir());
  const staging = await mkdtemp(join(stagingRoot, "dispatch-nhtsa-sync-"));
  const files: string[] = [];
  let expanded = 0;
  try {
    for (const archive of archives) {
      const bytes = await fetchBounded(fetcher, archive.url, MAX_ZIP, "application/zip, application/octet-stream");
      const file = join(staging, archive.name.replace(/\.zip$/i, ".tsv"));
      expanded += await extractNhtsaFlatFileToPath(bytes, file, Math.min(MAX_FILE, MAX_EXPANDED - expanded));
      files.push(file);
    }
    // Validation finishes for all sources before any manifest is published.
    return await importNhtsaPublicCatalog({ kind, files, sourceAsOf, directory, now, skipUnchanged: true });
  } finally {
    // Only delete this process-created, absolute temporary directory.
    if (dirname(resolve(staging)) === stagingRoot) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}
