import { resolveCatalogModel } from "./nhtsa-model-alias";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";


/** Read-only official public-data catalog. Publication is an explicit operator action. */
export type NhtsaCatalogKind = "communications" | "investigations";
export type NhtsaCatalogStatus = "AVAILABLE" | "STALE" | "NOT_IMPORTED" | "UNAVAILABLE";
export type ManufacturerCommunication = {
  id: string; bulletinNumber: string | null; publicationDate: string | null; type: string | null;
  component: string | null; system: string | null; subsystem: string | null; campaignNumber: string | null;
  summary: string; sourceUrl: string;
};
export type DefectInvestigation = {
  id: string; component: string | null; manufacturer: string | null; openedDate: string | null;
  closedDate: string | null; campaignNumber: string | null; title: string; summary: string; sourceUrl: string;
};
export type CatalogResult<T> = {
  status: NhtsaCatalogStatus; importedAt: string | null; sourceAsOf: string | null; sourceUrl: string;
  coverage: string; totalMatches: number | null; items: T[]; truncated: boolean;
};
type CatalogItem = ManufacturerCommunication | DefectInvestigation;
type Entry = { make: string; model: string; year: number; item: CatalogItem };
type Manifest = {
  version: 1 | 2; kind: NhtsaCatalogKind; generation: string; importedAt: string; sourceAsOf: string;
  files: Array<{ name: string; size: number; sha256: string }>; totalRows: number; skippedRows: number;
  uniqueRecords: number; shards: string[];
};

const SOURCE = "https://www.nhtsa.gov/nhtsa-datasets-and-apis";
// The public site provides search by NHTSA ID; do not invent PDF or exact document URLs.
const RECORD_SOURCE = "https://www.nhtsa.gov/recalls";
const MAX_INPUT_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_PARTITION_BYTES = 160 * 1024 * 1024;
const MAX_SPOOL_BYTES = 8 * 1024 * 1024 * 1024;
const FLUSH_BYTES = 16 * 1024 * 1024;
const MAX_SHARD_BYTES = 40 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 8_000_000;
const RESULT_LIMIT = 50;
const STALE_MS = 14 * 24 * 60 * 60 * 1000;

function root(directory?: string) {
  const configured = directory ?? process.env.NHTSA_PUBLIC_CATALOG_DIR;
  return configured?.trim() ? resolve(configured) : null;
}

function normalize(value: string) { return value.trim().replace(/\s+/g, " ").toUpperCase(); }
function clean(value: string, limit: number) { return value.trim().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, limit) || null; }
function date(value: string) {
  if (!/^\d{8}$/.test(value.trim())) return null;
  const raw = value.trim();
  const iso = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}
function shardKey(make: string, year: number, model?: string) { return createHash("sha256").update(model === undefined ? `${make}\0${year}` : `${make}\0${year}\0${model}`).digest("hex"); }

// TSBS.txt (14 columns) and INV.txt (11 columns), downloaded from NHTSA's data dictionary.
// Reject unsupported layouts instead of silently assigning a value to the wrong field.
export function parseNhtsaCatalogRow(kind: NhtsaCatalogKind, line: string): Entry | null {
  const fields = line.replace(/^\uFEFF/, "").split("\t");
  const header = fields[0].trim().replace(/^"|"$/g, "").toUpperCase();
  if (kind === "communications" ? header === "NHTSA ID NUMBER" : header === "NHTSA ACTION NUMBER") return null;
  const failure = () => new Error(`Unsupported ${kind} TSV row; use the current NHTSA flat-file layout.`);
  if (fields.length !== (kind === "communications" ? 14 : 11)) throw failure();
  const id = clean(fields[0], 20);
  if (!id || !(kind === "communications" ? /^\d{1,9}$/.test(id) : /^[A-Z0-9-]{3,10}$/i.test(id))) throw failure();
  const make = normalize(fields[kind === "communications" ? 7 : 1]);
  const model = normalize(fields[kind === "communications" ? 8 : 2]);
  const yearText = fields[kind === "communications" ? 9 : 3].trim();
  // Unknown years or non-vehicle rows cannot establish an exact vehicle match.
  if (yearText === "9999" || !yearText || !make || !model) return null;
  if (!/^\d{4}$/.test(yearText) || Number(yearText) < 1886 || Number(yearText) > 2200) throw failure();
  const year = Number(yearText);
  if (kind === "communications") {
    return { make, model, year, item: {
      id, bulletinNumber: clean(fields[3], 128), publicationDate: date(fields[4]), campaignNumber: clean(fields[5], 128),
      type: clean(fields[6], 80), component: clean(fields[10], 256), system: clean(fields[11], 516),
      subsystem: clean(fields[12], 516), summary: clean(fields[13], 4000) ?? "", sourceUrl: RECORD_SOURCE,
    } };
  }
  return { make, model, year, item: {
    id, component: clean(fields[4], 256), manufacturer: clean(fields[5], 200), openedDate: date(fields[6]),
    closedDate: date(fields[7]), campaignNumber: clean(fields[8], 20), title: clean(fields[9], 200) ?? "",
    summary: clean(fields[10], 6000) ?? "", sourceUrl: RECORD_SOURCE,
  } };
}

function combine(a: string | null, b: string | null) {
  return [...new Set([...(a?.split("; ") ?? []), ...(b?.split("; ") ?? [])])].join("; ").slice(0, 1500) || null;
}
function mergeRecord(previous: Entry, next: Entry): Entry {
  // The official source repeats the same communication/action across components.
  const a = previous.item; const b = next.item;
  const item = { ...a, component: combine(a.component, b.component), summary: a.summary.length >= b.summary.length ? a.summary : b.summary };
  if ("system" in a && "system" in b) {
    return { ...previous, item: { ...a, ...item, system: combine(a.system, b.system), subsystem: combine(a.subsystem, b.subsystem) } as ManufacturerCommunication };
  }
  if ("closedDate" in a && "closedDate" in b) {
    return { ...previous, item: { ...a, ...item, closedDate: [a.closedDate, b.closedDate].filter(Boolean).sort().at(-1) ?? null, campaignNumber: a.campaignNumber ?? b.campaignNumber } as DefectInvestigation };
  }
  throw new Error("Incompatible catalog record.");
}

// Split on bytes before decoding so even a damaged file with no newline stays bounded.
async function* boundedLines(path: string, maximum: number, onChunk?: (chunk: Buffer) => void) {
  let pending: Buffer = Buffer.alloc(0);
  const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
  for await (const raw of stream) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    onChunk?.(chunk);
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const segment = chunk.subarray(start, end === -1 ? chunk.length : end);
      if (pending.length + segment.length > maximum) throw new Error("Catalog input exceeds supported row limits.");
      const line = pending.length ? Buffer.concat([pending, segment]) : segment;
      if (end === -1) { pending = line; break; }
      pending = Buffer.alloc(0);
      yield line.toString("utf8").replace(/\r$/, "");
      start = end + 1;
    }
  }
  if (pending.length) yield pending.toString("utf8").replace(/\r$/, "");
}

/** Explicit local-review mode; normal catalog operations are unchanged when unset. */
export function isNhtsaCatalogReadOnly() {
  return process.env.NHTSA_PUBLIC_CATALOG_READ_ONLY === "1";
}

/** Import a complete *operator-selected* set of extracted official TSV files for one source.
 * All inputs are validated before publication. A failed publication leaves the old manifest intact.
 */
export async function importNhtsaPublicCatalog(options: {
  kind: NhtsaCatalogKind; files: readonly string[]; sourceAsOf: string; directory?: string; now?: () => Date; skipUnchanged?: boolean;
}): Promise<Manifest> {
  if (isNhtsaCatalogReadOnly()) throw new Error("NHTSA catalog is read-only in this review environment.");
  const directory = root(options.directory);
  if (!directory) throw new Error("Set NHTSA_PUBLIC_CATALOG_DIR or specify an explicit catalog directory.");
  if (!["communications", "investigations"].includes(options.kind)) throw new Error("Invalid catalog source.");
  if (!options.files.length || options.files.length > 20 || new Set(options.files.map(file => resolve(file))).size !== options.files.length) throw new Error("Supply 1–20 distinct extracted TSV files.");
  const now = (options.now ?? (() => new Date()))();
  if (date(options.sourceAsOf.replaceAll("-", "")) !== options.sourceAsOf || options.sourceAsOf > now.toISOString().slice(0, 10)) throw new Error("Supply the archive publication date (YYYY-MM-DD), not a future date.");
  const files: Manifest["files"] = [];
  const generation = randomUUID();
  const target = join(directory, generation);
  const temporary = join(directory, `${options.kind}-${generation}.tmp`);
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, "partition-"));
  let published = false;
  let totalRows = 0, skippedRows = 0, bytes = 0, spoolBytes = 0, bufferedBytes = 0, uniqueRecords = 0;
  const buffers = new Map<string, string[]>();
  const partitionSizes = new Map<string, number>();
  const shards: string[] = [];
  const flush = async () => {
    for (const [partition, lines] of buffers) await appendFile(join(staging, partition), lines.join(""));
    buffers.clear(); bufferedBytes = 0;
  };
  // Partition by exact vehicle, not whole make/year. Only a bounded partition is
  // in memory at a time; the old v1 make/year snapshots remain readable.
  let prior: Manifest | null = null;
  if (options.skipUnchanged) {
    try {
      const value = await readBounded(join(directory, `${options.kind}.json`), MAX_MANIFEST_BYTES);
      if (isManifest(value, options.kind) && value.version === 2) prior = value;
    } catch { /* No usable prior generation. */ }
  }
  let unchanged = Boolean(prior && prior.sourceAsOf === options.sourceAsOf);
  try {
    for (const path of options.files) {
      const info = await stat(path);
      bytes += info.size;
      if (!info.isFile() || !info.size || bytes > MAX_INPUT_BYTES) throw new Error("Input files must be nonempty regular files, at most 4 GiB combined.");
      const hash = createHash("sha256");
      let actualBytes = 0;
      for await (const line of boundedLines(path, 64_000, chunk => {
        hash.update(chunk); actualBytes += chunk.length;
        if (actualBytes > info.size) throw new Error("Catalog input changed while reading.");
      })) {
        if (!line.trim()) continue;
        if (++totalRows > MAX_ROWS || line.length > 16_000) throw new Error("Catalog input exceeds supported row limits.");
        const entry = parseNhtsaCatalogRow(options.kind, line);
        if (!entry) { skippedRows++; continue; }
        const hash = shardKey(entry.make, entry.year, entry.model);
        const partition = hash.slice(0, 2);
        const record = JSON.stringify(entry) + "\n";
        const size = Buffer.byteLength(record);
        const partitionSize = (partitionSizes.get(partition) ?? 0) + size;
        spoolBytes += size;
        if (partitionSize > MAX_PARTITION_BYTES || spoolBytes > MAX_SPOOL_BYTES) throw new Error("Catalog partition exceeds safe processing size.");
        partitionSizes.set(partition, partitionSize);
        const buffer = buffers.get(partition) ?? [];
        buffer.push(record); buffers.set(partition, buffer); bufferedBytes += size;
        if (bufferedBytes >= FLUSH_BYTES) await flush();
      }
      if (actualBytes !== info.size) throw new Error("Catalog input changed while reading.");
      files.push({ name: basename(path), size: info.size, sha256: hash.digest("hex") });
    }
    await flush();
    if (!partitionSizes.size) throw new Error("No exact vehicle records found; existing catalog was not replaced.");
    if (!prior || prior.files.length !== files.length || !files.every(file => prior?.files.some(previous => previous.name === file.name && previous.sha256 === file.sha256 && previous.size === file.size))) unchanged = false;
    await mkdir(target, { recursive: true });
    const priorShards = new Set(prior?.shards ?? []);
    for (const partition of [...partitionSizes.keys()].sort()) {
      const groups = new Map<string, Map<string, Entry>>();
      for await (const line of boundedLines(join(staging, partition), 128_000)) {
        const entry = JSON.parse(line) as Entry;
        const shard = shardKey(entry.make, entry.year, entry.model);
        const group = groups.get(shard) ?? new Map<string, Entry>();
        const previous = group.get(entry.item.id);
        group.set(entry.item.id, previous ? mergeRecord(previous, entry) : entry);
        groups.set(shard, group);
      }
      for (const [key, group] of groups) {
        const data = JSON.stringify([...group.values()]);
        const size = Buffer.byteLength(data);
        if (size > MAX_SHARD_BYTES) throw new Error("Catalog vehicle shard exceeds supported size.");
        uniqueRecords += group.size; shards.push(key);
        if (unchanged && prior) {
          try {
            const old = join(directory, prior.generation, `${key}.json`);
            const info = await stat(old);
            if (!priorShards.has(key) || !info.isFile() || info.size !== size || await readFile(old, "utf8") !== data) unchanged = false;
          } catch { unchanged = false; }
        }
        await writeFile(join(target, `${key}.json`), data, { flag: "wx", flush: true });
      }
    }
    if (unchanged && prior && prior.shards.length === shards.length && prior.uniqueRecords === uniqueRecords && prior.totalRows === totalRows && prior.skippedRows === skippedRows) return prior;
    const manifest: Manifest = { version: 2, kind: options.kind, generation, importedAt: now.toISOString(), sourceAsOf: options.sourceAsOf, files, totalRows, skippedRows, uniqueRecords, shards };
    const data = JSON.stringify(manifest);
    if (Buffer.byteLength(data) > MAX_MANIFEST_BYTES) throw new Error("Catalog index exceeds supported size.");
    await writeFile(temporary, data, { flag: "wx", flush: true });
    await rename(temporary, join(directory, `${options.kind}.json`));
    published = true;
    return manifest;
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
    // Both paths are created inside the explicitly configured catalog directory by
    // this invocation. Do not remove earlier published generations.
    if (dirname(resolve(staging)) === resolve(directory) && basename(staging).startsWith("partition-")) await rm(staging, { recursive: true, force: true }).catch(() => {});
    if (!published && dirname(resolve(target)) === resolve(directory) && basename(target) === generation) await rm(target, { recursive: true, force: true }).catch(() => {});
  }
}

async function readBounded(path: string, maximum: number) {
  const info = await stat(path);
  if (!info.isFile() || info.size > maximum) throw new Error("Invalid catalog artifact.");
  const content = await readFile(path, "utf8");
  if (Buffer.byteLength(content) > maximum) throw new Error("Invalid catalog artifact.");
  return JSON.parse(content) as unknown;
}
function isManifest(value: unknown, kind: NhtsaCatalogKind): value is Manifest {
  if (!value || typeof value !== "object") return false;
  const m = value as Manifest;
  return (m.version === 1 || m.version === 2) && m.kind === kind && typeof m.generation === "string" && /^[a-f0-9-]{36}$/.test(m.generation)
    && typeof m.importedAt === "string" && Number.isFinite(Date.parse(m.importedAt))
    && typeof m.sourceAsOf === "string" && date(m.sourceAsOf.replaceAll("-", "")) === m.sourceAsOf
    && Array.isArray(m.files) && m.files.length > 0 && m.files.length <= 20 && Array.isArray(m.shards)
    && m.shards.every(key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key));
}
function isEntry(value: unknown, kind: NhtsaCatalogKind, make: string, year: number): value is Entry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Entry;
  if (entry.make !== make || entry.year !== year || typeof entry.model !== "string" || !entry.model || !entry.item || typeof entry.item !== "object") return false;
  const item = entry.item;
  const nullableText = (v: unknown) => v === null || typeof v === "string";
  if (typeof item.id !== "string" || typeof item.summary !== "string" || !nullableText(item.component) || !nullableText(item.campaignNumber) || item.sourceUrl !== RECORD_SOURCE) return false;
  if (kind === "communications") return "publicationDate" in item && /^\d{1,9}$/.test(item.id) && [item.bulletinNumber, item.publicationDate, item.type, item.system, item.subsystem].every(nullableText);
  return "openedDate" in item && /^[A-Z0-9-]{3,10}$/i.test(item.id) && typeof item.title === "string" && [item.manufacturer, item.openedDate, item.closedDate].every(nullableText);
}
function unavailable<T>(status: "NOT_IMPORTED" | "UNAVAILABLE"): CatalogResult<T> {
  return { status, importedAt: null, sourceAsOf: null, sourceUrl: SOURCE, coverage: status === "NOT_IMPORTED" ? "Official dataset not imported." : "Imported dataset unavailable; check source.", totalMatches: null, items: [], truncated: false };
}

/** Management metadata only; no customer data or filesystem paths. */
export async function getNhtsaCatalogManifestStatus(kind: NhtsaCatalogKind, directory?: string, now: () => Date = () => new Date()) {
  const location = root(directory);
  const missing = (status: NhtsaCatalogStatus) => ({ status, sourceAsOf: null, importedAt: null, uniqueRecords: null, totalRows: null, skippedRows: null, generation: null });
  if (!location) return missing("NOT_IMPORTED");
  try {
    const value = await readBounded(join(location, `${kind}.json`), MAX_MANIFEST_BYTES);
    if (!isManifest(value, kind) || ![value.uniqueRecords, value.totalRows, value.skippedRows].every(n => Number.isSafeInteger(n) && n >= 0) || !value.uniqueRecords || value.uniqueRecords > value.totalRows || value.skippedRows > value.totalRows) return missing("UNAVAILABLE");
    const { sourceAsOf, importedAt, uniqueRecords, totalRows, skippedRows, generation } = value;
    const status: NhtsaCatalogStatus = now().getTime() - Date.parse(`${sourceAsOf}T00:00:00Z`) > STALE_MS ? "STALE" : "AVAILABLE";
    return { status, sourceAsOf, importedAt, uniqueRecords, totalRows, skippedRows, generation };
  } catch (error) {
    return missing((error as NodeJS.ErrnoException).code === "ENOENT" ? "NOT_IMPORTED" : "UNAVAILABLE");
  }
}

async function query<T extends CatalogItem>(kind: NhtsaCatalogKind, directory: string | null, input: { make: string; model: string; year: number; search?: string; now?: () => Date }): Promise<CatalogResult<T>> {
  if (!directory) return unavailable("NOT_IMPORTED");
  let manifest: unknown;
  try { manifest = await readBounded(join(directory, `${kind}.json`), MAX_MANIFEST_BYTES); }
  catch (error) { return unavailable((error as NodeJS.ErrnoException).code === "ENOENT" ? "NOT_IMPORTED" : "UNAVAILABLE"); }
  if (!isManifest(manifest, kind)) return unavailable("UNAVAILABLE");
  try {
    const make = normalize(input.make), model = normalize(input.model);
    const key = shardKey(make, input.year, manifest.version === 2 ? model : undefined);
    const entries = manifest.shards.includes(key) ? await readBounded(join(directory, manifest.generation, `${key}.json`), MAX_SHARD_BYTES) : [];
    if (!Array.isArray(entries) || !entries.every(entry => isEntry(entry, kind, make, input.year) && (manifest.version === 1 || entry.model === model))) return unavailable("UNAVAILABLE");
    // Query is local only. Never transmit customer concern/keywords to the source.
    const terms = normalize(input.search?.slice(0, 300) ?? "").split(" ").filter(Boolean);
    const matched = entries.filter(entry => entry.model === model)
      .map(entry => entry.item as T).filter(item => {
        const haystack = normalize(Object.values(item).filter(value => typeof value === "string").join(" "));
        return terms.every(term => haystack.includes(term));
      }).sort((a, b) => (("publicationDate" in b ? b.publicationDate : b.openedDate) ?? "").localeCompare(("publicationDate" in a ? a.publicationDate : a.openedDate) ?? "") || a.id.localeCompare(b.id));
    const stale = (input.now ?? (() => new Date()))().getTime() - Date.parse(`${manifest.sourceAsOf}T00:00:00Z`) > STALE_MS;
    return { status: stale ? "STALE" : "AVAILABLE", importedAt: manifest.importedAt, sourceAsOf: manifest.sourceAsOf, sourceUrl: SOURCE,
      coverage: `Matches within ${manifest.files.length} operator-imported official file(s); exact year/make/model only, not complete coverage.`,
      totalMatches: matched.length, items: matched.slice(0, RESULT_LIMIT), truncated: matched.length > RESULT_LIMIT };
  } catch { return unavailable("UNAVAILABLE"); }
}

export async function getNhtsaPublicCatalog(input: { make: string; model: string; year: number; search?: string; directory?: string; now?: () => Date; catalogVariant?: string; verifiedConfiguration?: string | null }) {
  const modelMatch = resolveCatalogModel(input);
  const lookup = { ...input, model: modelMatch.sourceModel };
  const directory = root(input.directory);
  const [manufacturerCommunications, investigations] = await Promise.all([
    query<ManufacturerCommunication>("communications", directory, lookup), query<DefectInvestigation>("investigations", directory, lookup),
  ]);
  return { manufacturerCommunications, investigations, modelMatch };
}

/** Fast coverage triage from immutable v2 manifest keys. This is index membership,
 * not an assertion that a shard is readable, or that a VIN is covered. */
export async function loadNhtsaCatalogCoverageIndex(directory?: string, now = new Date()) {
  const location = root(directory);
  async function load(kind: NhtsaCatalogKind) {
    if (!location) return null;
    try {
      const value = await readBounded(join(location, `${kind}.json`), MAX_MANIFEST_BYTES);
      if (!isManifest(value, kind) || value.version !== 2) return null;
      return { keys: new Set(value.shards), stale: now.getTime() - Date.parse(`${value.sourceAsOf}T00:00:00Z`) > STALE_MS, sourceAsOf: value.sourceAsOf, importedAt: value.importedAt, generation: value.generation };
    } catch { return null; }
  }
  const [communications, investigations] = await Promise.all([load("communications"), load("investigations")]);
  // Present the dates from the same immutable index generation being queried.
  const source = (value: Awaited<ReturnType<typeof load>>) => value
    ? { status: value.stale ? "STALE" as const : "AVAILABLE" as const, sourceAsOf: value.sourceAsOf, importedAt: value.importedAt, generation: value.generation }
    : { status: "UNAVAILABLE" as const, sourceAsOf: null, importedAt: null, generation: null };
  return {
    available: communications !== null && investigations !== null,
    stale: Boolean(communications?.stale || investigations?.stale),
    sources: { communications: source(communications), investigations: source(investigations) },
    match(input: { make: string; model: string; year: number }) {
      const key = shardKey(normalize(input.make), input.year, normalize(input.model));
      return { communications: communications ? communications.keys.has(key) : null, investigations: investigations ? investigations.keys.has(key) : null };
    },
  };
}
