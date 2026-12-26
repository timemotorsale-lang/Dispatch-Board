import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { getNhtsaCatalogManifestStatus, isNhtsaCatalogReadOnly, type NhtsaCatalogKind } from "./nhtsa-public-catalog";
import { synchronizeNhtsaCatalog } from "./nhtsa-sync-download";

export const NHTSA_SYNC_INTERVAL_MS = 60_000;
const HEARTBEAT_STALE_MS = 5 * NHTSA_SYNC_INTERVAL_MS;
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_HISTORY = 40;
const KINDS = ["communications", "investigations"] as const;

export class NhtsaSyncError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

export type SyncResult = { sourceAsOf: string; uniqueRecords: number; totalRows: number; skippedRows: number; generation: string; importedAt: string };
export type SyncJob = {
  id: string; kind: NhtsaCatalogKind; status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "INTERRUPTED";
  trigger: "MANUAL" | "SCHEDULED"; requestedBy: string;
  queuedAt: string; startedAt: string | null; completedAt: string | null; error: string | null; result: SyncResult | null;
};
type State = {
  version: 1;
  schedule: { enabled: boolean; lastQueuedDate: string | null; updatedAt: string | null; updatedBy: string | null };
  heartbeatAt: string | null;
  workerToken: string | null;
  jobs: SyncJob[];
};
type WorkerLock = { token: string; pid: number; host: string; startedAt: string };
type Clock = () => Date;
const realClock: Clock = () => new Date();
const initial = (): State => ({
  version: 1, schedule: { enabled: false, lastQueuedDate: null, updatedAt: null, updatedBy: null },
  heartbeatAt: null, workerToken: null, jobs: [],
});

function configuredRoot(directory?: string) {
  const value = directory ?? process.env.NHTSA_PUBLIC_CATALOG_DIR;
  return value?.trim() ? resolve(value) : null;
}
function requireRoot(directory?: string): string {
  if (isNhtsaCatalogReadOnly()) throw new NhtsaSyncError("NHTSA catalog is read-only in this review environment.", 409);
  const root = configuredRoot(directory);
  if (!root) throw new NhtsaSyncError("Configure NHTSA_PUBLIC_CATALOG_DIR in both application and worker environments.", 409);
  return root;
}
const stateDir = (directory: string) => join(directory, ".sync");
const stateFile = (directory: string) => join(stateDir(directory), "state.json");
const workerFile = (directory: string) => join(stateDir(directory), "worker.lock");
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";
const isExists = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "EEXIST";
const isStringOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";
const validTime = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
const optionalTime = (v: unknown) => v === null || validTime(v);
const supportedKind = (v: unknown): v is NhtsaCatalogKind => KINDS.includes(v as NhtsaCatalogKind);
function validResult(value: unknown): value is SyncResult {
  if (!value || typeof value !== "object") return false;
  const item = value as SyncResult;
  return typeof item.sourceAsOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.sourceAsOf)
    && validTime(item.importedAt) && typeof item.generation === "string" && /^[a-f0-9-]{36}$/.test(item.generation)
    && [item.uniqueRecords, item.totalRows, item.skippedRows].every(n => Number.isSafeInteger(n) && n >= 0);
}
// Persist only the operational summary, never the potentially multi-megabyte shard index.
function compactResult(result: SyncResult): SyncResult {
  const { sourceAsOf, uniqueRecords, totalRows, skippedRows, generation, importedAt } = result;
  return { sourceAsOf, uniqueRecords, totalRows, skippedRows, generation, importedAt };
}
function validJob(value: unknown): value is SyncJob {
  if (!value || typeof value !== "object") return false;
  const job = value as SyncJob;
  return typeof job.id === "string" && supportedKind(job.kind)
    && ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "INTERRUPTED"].includes(job.status)
    && ["MANUAL", "SCHEDULED"].includes(job.trigger) && typeof job.requestedBy === "string"
    && validTime(job.queuedAt) && optionalTime(job.startedAt) && optionalTime(job.completedAt)
    && isStringOrNull(job.error) && (job.result === null || validResult(job.result));
}
async function readObject(path: string, max = 256 * 1024): Promise<unknown> {
  const info = await stat(path);
  if (!info.isFile() || info.size > max) throw new NhtsaSyncError("Invalid synchronization state. Operator review required.", 409);
  const content = await readFile(path, "utf8");
  if (Buffer.byteLength(content) > max) throw new NhtsaSyncError("Invalid synchronization state. Operator review required.", 409);
  try { return JSON.parse(content); }
  catch { throw new NhtsaSyncError("Invalid synchronization state. Operator review required.", 409); }
}
async function readState(directory: string): Promise<State> {
  let value: unknown;
  try { value = await readObject(stateFile(directory), 5 * 1024 * 1024); }
  catch (error) { if (isMissing(error)) return initial(); throw error; }
  const state = value as State;
  if (!state || state.version !== 1 || !state.schedule || typeof state.schedule.enabled !== "boolean"
    || !isStringOrNull(state.schedule.lastQueuedDate) || !optionalTime(state.schedule.updatedAt) || !isStringOrNull(state.schedule.updatedBy)
    || !optionalTime(state.heartbeatAt) || !isStringOrNull(state.workerToken)
    || !Array.isArray(state.jobs) || state.jobs.length > MAX_HISTORY + 2 || !state.jobs.every(validJob)) {
    throw new NhtsaSyncError("Invalid synchronization state. Operator review required.", 409);
  }
  // Older trial state can contain a full catalog manifest; normalize on read
  // and persist the compact form on the next authorized state transition.
  state.jobs = state.jobs.map(job => ({ ...job, result: job.result ? compactResult(job.result) : null }));
  return state;
}
async function readWorkerLock(directory: string): Promise<WorkerLock | null> {
  let value: unknown;
  try { value = await readObject(workerFile(directory), 4096); }
  catch (error) { if (isMissing(error)) return null; throw error; }
  const lock = value as WorkerLock;
  if (!lock || typeof lock.token !== "string" || !Number.isInteger(lock.pid) || lock.pid <= 0
    || typeof lock.host !== "string" || !validTime(lock.startedAt)) throw new NhtsaSyncError("Invalid worker lock. Stop the worker and inspect its lock before recovery.", 409);
  return lock;
}
async function writeState(directory: string, state: State) {
  // Keep active jobs even if history was filled between worker passes.
  const active = state.jobs.filter(job => job.status === "QUEUED" || job.status === "RUNNING");
  const history = state.jobs.filter(job => job.status !== "QUEUED" && job.status !== "RUNNING").slice(0, MAX_HISTORY);
  state.jobs = [...active, ...history].sort((a, b) => b.queuedAt.localeCompare(a.queuedAt));
  const temp = join(stateDir(directory), `state-${randomUUID()}.tmp`);
  try {
    const data = JSON.stringify(state);
    if (Buffer.byteLength(data) > 256 * 1024) throw new NhtsaSyncError("Invalid synchronization state. Operator review required.", 409);
    await writeFile(temp, data, { flag: "wx", flush: true });
    await rename(temp, stateFile(directory));
  } finally { await unlink(temp).catch(error => { if (!isMissing(error)) throw error; }); }
}

// Short exclusive cross-process mutex for state transitions. Never break an abandoned
// mutex automatically: process death during publication requires operator inspection.
async function withState<T>(directory: string, change: (state: State) => Promise<T> | T): Promise<T> {
  await mkdir(stateDir(directory), { recursive: true });
  const name = join(stateDir(directory), "state.lock");
  let lock: Awaited<ReturnType<typeof open>> | null = null;
  for (let i = 0; i < 40; i++) {
    try { lock = await open(name, "wx"); break; }
    catch (error) { if (!isExists(error)) throw error; await new Promise(r => setTimeout(r, 50)); }
  }
  if (!lock) throw new NhtsaSyncError("Synchronization state is busy. Retry; if persistent, stop workers and review the state lock.", 409);
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, host: hostname(), acquiredAt: new Date().toISOString() }));
    const state = await readState(directory);
    const result = await change(state);
    await writeState(directory, state);
    return result;
  } finally {
    await lock.close();
    await unlink(name);
  }
}
function stale(timestamp: string | null, now: Date) {
  if (!timestamp) return true;
  const delta = now.getTime() - Date.parse(timestamp);
  return delta >= HEARTBEAT_STALE_MS || delta < 0;
}
function needsRecovery(state: State, lock: WorkerLock | null, time: Date) {
  return lock ? state.workerToken !== lock.token || stale(state.heartbeatAt, time)
    : Boolean(state.workerToken || state.jobs.some(job => job.status === "RUNNING"));
}
function validateActor(actorId: string) {
  if (typeof actorId !== "string" || !actorId.trim() || actorId.length > 128) throw new NhtsaSyncError("An authorized operator is required.", 400);
}
function newJob(kind: NhtsaCatalogKind, trigger: SyncJob["trigger"], requestedBy: string, time: Date): SyncJob {
  return { id: randomUUID(), kind, status: "QUEUED", trigger, requestedBy, queuedAt: time.toISOString(), startedAt: null, completedAt: null, error: null, result: null };
}
function enqueue(state: State, kinds: readonly NhtsaCatalogKind[], trigger: SyncJob["trigger"], actorId: string, time: Date) {
  for (const kind of kinds) {
    if (state.jobs.some(job => job.kind === kind && (job.status === "QUEUED" || job.status === "RUNNING"))) continue;
    state.jobs.unshift(newJob(kind, trigger, actorId, time));
  }
}
function chicagoDate(time: Date) {
  const pieces = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(time);
  const piece = (name: string) => pieces.find(p => p.type === name)?.value;
  return `${piece("year")}-${piece("month")}-${piece("day")}`;
}

export async function getNhtsaSyncOverview(directory?: string, now: Clock = realClock) {
  const root = configuredRoot(directory);
  const readOnly = isNhtsaCatalogReadOnly();
  const state = root && !readOnly ? await readState(root) : initial();
  const lock = root && !readOnly ? await readWorkerLock(root) : null;
  const time = now();
  const workerStatus = needsRecovery(state, lock, time) ? "RECOVERY_REQUIRED"
    : lock && state.jobs.some(job => job.status === "RUNNING") ? "RUNNING"
    : !state.heartbeatAt ? "NOT_OBSERVED" : stale(state.heartbeatAt, time) ? "STALE" : "HEALTHY";
  const sources = await Promise.all(KINDS.map(async kind => ({
    kind,
    ...(root ? await getNhtsaCatalogManifestStatus(kind, root, now) : { status: "NOT_IMPORTED" as const, sourceAsOf: null, importedAt: null, uniqueRecords: null, totalRows: null, skippedRows: null, generation: null }),
    latestJob: state.jobs.find(job => job.kind === kind) ?? null,
  })));
  return {
    configured: Boolean(root), readOnly, schedule: state.schedule,
    worker: { status: workerStatus as "NOT_OBSERVED" | "HEALTHY" | "STALE" | "RUNNING" | "RECOVERY_REQUIRED", heartbeatAt: state.heartbeatAt },
    sources, jobs: state.jobs,
  };
}
export async function queueNhtsaSync(input: { kind: NhtsaCatalogKind | "all"; actorId: string; directory?: string; now?: Clock }) {
  validateActor(input.actorId);
  if (input.kind !== "all" && !supportedKind(input.kind)) throw new NhtsaSyncError("Unknown synchronization source.", 400);
  const directory = requireRoot(input.directory), now = input.now ?? realClock;
  await withState(directory, async state => {
    if (needsRecovery(state, await readWorkerLock(directory), now())) throw new NhtsaSyncError("Interrupted worker requires operator recovery before queuing new jobs.", 409);
    enqueue(state, input.kind === "all" ? KINDS : [input.kind], "MANUAL", input.actorId, now());
  });
  return getNhtsaSyncOverview(directory, now);
}
export async function setNhtsaSyncSchedule(input: { enabled: boolean; actorId: string; directory?: string; now?: Clock }) {
  validateActor(input.actorId);
  if (typeof input.enabled !== "boolean") throw new NhtsaSyncError("An enabled or disabled schedule is required.", 400);
  const directory = requireRoot(input.directory), now = input.now ?? realClock;
  await withState(directory, state => { state.schedule = { ...state.schedule, enabled: input.enabled, updatedBy: input.actorId, updatedAt: now().toISOString() }; });
  return getNhtsaSyncOverview(directory, now);
}

function localLockAlive(lock: WorkerLock) {
  if (lock.host !== hostname()) return false; // A remote process must be independently confirmed stopped by the operator.
  try { process.kill(lock.pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}
// Only known source validation messages are persisted in manager-visible state.
// OS errors, arbitrary HTML, filesystem names and credentials never enter history.
const allowedFailureMessages = new Set([
  "Unknown NHTSA catalog.", "Unsupported NHTSA coverage year.",
  "NHTSA coverage exceeds the bounded catalog import.", "NHTSA archive update date could not be verified.",
  "NHTSA archive update date is invalid or future dated.", "Unexpected NHTSA archive download destination.",
  "Duplicate NHTSA archive in official listing.", "Official NHTSA source download failed.",
  "NHTSA response exceeds safe download limits.", "NHTSA returned an empty response.",
  "NHTSA archive is not a valid single flat-file ZIP.", "Invalid synchronization result.",
  "Input files must be nonempty regular files, at most 4 GiB combined.", "Catalog partition exceeds safe processing size.", "Catalog vehicle shard exceeds supported size.", "Catalog index exceeds supported size.",
  "Catalog input exceeds supported row limits.", "Catalog input changed while reading.",
  "No exact vehicle records found; existing catalog was not replaced.", "Catalog make/year shard exceeds supported size.",
  "Unsupported communications TSV row; use the current NHTSA flat-file layout.",
  "Unsupported investigations TSV row; use the current NHTSA flat-file layout.",
]);
function safeFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (allowedFailureMessages.has(message)) return message;
  if (/^Official NHTSA listing is incomplete: missing (?:TSBS_RECEIVED_\d{4}-\d{4}\.zip|FLAT_INV\.zip)(?:, (?:TSBS_RECEIVED_\d{4}-\d{4}\.zip|FLAT_INV\.zip))*\.$/.test(message) && message.length <= 1024) return message;
  return "Download, validation, or publication failed. Review catalog status and retry; prior published data remains available if publication did not complete.";
}

type RunOptions = { directory?: string; now?: Clock; recover?: boolean; runner?: (kind: NhtsaCatalogKind, directory: string, options: { now: Clock }) => Promise<SyncResult> };
/** One scheduler pass. An explicit recovery is only allowed after the orphaned
 * worker is confirmed stopped; it records interrupted jobs, does not replay them. */
export async function runNhtsaSyncWorker(input: RunOptions = {}) {
  const directory = requireRoot(input.directory), now = input.now ?? realClock;
  const token = randomUUID();
  await withState(directory, async state => {
    const prior = await readWorkerLock(directory);
    const orphan = Boolean(prior || state.workerToken || state.jobs.some(job => job.status === "RUNNING"));
    if (orphan) {
      if (!input.recover) throw new NhtsaSyncError("Another worker is running or recovery is required. Do not start a second worker.", 409);
      if ((prior && localLockAlive(prior)) || ((!prior || prior.host !== hostname()) && !stale(state.heartbeatAt, now()))) throw new NhtsaSyncError("Worker still active or heartbeat is recent; recovery denied.", 409);
      for (const job of state.jobs) if (job.status === "RUNNING") {
        job.status = "INTERRUPTED"; job.completedAt = now().toISOString();
        job.error = "Previous worker interrupted. Review active catalog and queue a manual retry if needed.";
      }
      if (prior) await unlink(workerFile(directory));
    } else if (input.recover) throw new NhtsaSyncError("No interrupted worker requires recovery.", 409);
    await writeFile(workerFile(directory), JSON.stringify({ token, pid: process.pid, host: hostname(), startedAt: now().toISOString() }), { flag: "wx", flush: true });
    state.workerToken = token;
    state.heartbeatAt = now().toISOString();
    if (!input.recover && state.schedule.enabled) {
      const day = chicagoDate(now());
      if (!state.schedule.lastQueuedDate || state.schedule.lastQueuedDate < day) {
        // Existing manual attempts on the same local day already satisfy the daily run.
        const due = KINDS.filter(kind => !state.jobs.some(job => job.kind === kind && chicagoDate(new Date(job.queuedAt)) === day));
        enqueue(state, due, "SCHEDULED", "SCHEDULER", now());
        state.schedule.lastQueuedDate = day;
      }
    }
  });
  const fenced = <T,>(action: (state: State) => Promise<T> | T) => withState(directory, async state => {
    if (state.workerToken !== token || (await readWorkerLock(directory))?.token !== token) throw new NhtsaSyncError("Worker lock was lost. Operator review required.", 409);
    state.heartbeatAt = now().toISOString();
    return action(state);
  });
  let heartbeatError = false;
  let heartbeat: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    heartbeat = heartbeat.then(() => fenced(() => undefined)).catch(() => { heartbeatError = true; });
  }, HEARTBEAT_INTERVAL_MS);
  timer.unref();
  let processed = 0, failed = 0;
  try {
    // At most one job for each source per pass, even if queued again during the pass.
    const seen = new Set<NhtsaCatalogKind>();
    while (!input.recover) {
      const job = await fenced(state => {
        if (heartbeatError) throw new NhtsaSyncError("Worker heartbeat failed. Operator review required.", 409);
        const selected = [...state.jobs].reverse().find(job => job.status === "QUEUED" && !seen.has(job.kind));
        if (!selected) return null;
        selected.status = "RUNNING"; selected.startedAt = now().toISOString();
        return { ...selected };
      });
      if (!job) break;
      seen.add(job.kind);
      let result: SyncResult | null = null;
      let failure: string | null = null;
      try {
        result = await (input.runner ?? synchronizeNhtsaCatalog)(job.kind, directory, { now });
        if (!validResult(result)) throw new Error("Invalid synchronization result.");
        result = compactResult(result);
      } catch (error) { result = null; failure = safeFailure(error); }
      if (!result) failed++;
      await fenced(state => {
        const current = state.jobs.find(item => item.id === job.id && item.status === "RUNNING");
        if (!current) throw new NhtsaSyncError("Running job not found. Operator review required.", 409);
        current.status = result ? "SUCCEEDED" : "FAILED"; current.result = result; current.completedAt = now().toISOString();
        current.error = failure;
      });
      processed++;
    }
  } finally {
    clearInterval(timer);
    await heartbeat;
    // A running record means the pass did not complete durably; leave the lock
    // and heartbeat evidence for explicit operator recovery, not silent takeover.
    await fenced(async state => {
      if (state.jobs.some(job => job.status === "RUNNING")) return;
      await unlink(workerFile(directory));
      state.workerToken = null;
    });
  }
  return { processed, failed, overview: await getNhtsaSyncOverview(directory, now) };
}
