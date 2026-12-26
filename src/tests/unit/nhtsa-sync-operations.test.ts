import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getNhtsaSyncOverview, queueNhtsaSync, runNhtsaSyncWorker, setNhtsaSyncSchedule } from "@/server/vehicle-identification/nhtsa-sync-operations";
import { synchronizeNhtsaCatalog } from "@/server/vehicle-identification/nhtsa-sync-download";
import { importNhtsaPublicCatalog } from "@/server/vehicle-identification/nhtsa-public-catalog";

const dirs: string[] = [];
const clock = (iso = "2026-12-23T15:00:00Z") => () => new Date(iso);
const manager = "manager-001";
async function fixture() { const directory = await mkdtemp(join(tmpdir(), "dispatch-nhtsa-sync-")); dirs.push(directory); return directory; }
const runner = vi.fn(async () => ({
  sourceAsOf: "2026-12-22", importedAt: "2026-12-23T15:00:00Z", generation: "12345678-1234-1234-1234-123456789abc", uniqueRecords: 42, totalRows: 45, skippedRows: 3,
}));
afterEach(async () => {
  vi.unstubAllEnvs();
  runner.mockClear();
  // Resolve and check the exact mkdtemp roots before deleting their fixture contents.
  for (const directory of dirs.splice(0)) {
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("dispatch-nhtsa-sync-")) throw new Error("Unexpected test directory");
    await rm(target, { recursive: true, force: true });
  }
});

describe("NHTSA synchronization center", () => {
  it("performs a read-only initial overview and requires configured storage for changes", async () => {
    const dir = await fixture();
    expect(await getNhtsaSyncOverview(dir, clock())).toMatchObject({
      configured: true, schedule: { enabled: false }, worker: { status: "NOT_OBSERVED" },
      sources: [{ kind: "communications", status: "NOT_IMPORTED" }, { kind: "investigations", status: "NOT_IMPORTED" }], jobs: [],
    });
    await expect(readFile(join(dir, ".sync", "state.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await getNhtsaSyncOverview("", clock())).toMatchObject({ configured: false });
    await expect(queueNhtsaSync({ kind: "all", actorId: manager, directory: "" })).rejects.toMatchObject({ status: 409 });
    await expect(queueNhtsaSync({ kind: "all", actorId: "", directory: dir })).rejects.toMatchObject({ status: 400 });
  });
  it("keeps a shared public snapshot readable while rejecting all mutations and ignoring worker state", async () => {
    const directory = await fixture(), now = clock();
    await queueNhtsaSync({ kind: "all", actorId: manager, directory, now });
    const state = join(directory, ".sync", "state.json");
    const before = await readFile(state, "utf8");
    vi.stubEnv("NHTSA_PUBLIC_CATALOG_READ_ONLY", "1");
    const overview = await getNhtsaSyncOverview(directory, now);
    expect(overview).toMatchObject({ readOnly: true, jobs: [], schedule: { enabled: false }, worker: { status: "NOT_OBSERVED" } });
    await expect(queueNhtsaSync({ kind: "all", actorId: manager, directory, now })).rejects.toMatchObject({ status: 409 });
    await expect(setNhtsaSyncSchedule({ enabled: true, actorId: manager, directory, now })).rejects.toMatchObject({ status: 409 });
    await expect(runNhtsaSyncWorker({ directory, now, runner })).rejects.toMatchObject({ status: 409 });
    expect(runner).not.toHaveBeenCalled();
    const fetcher = vi.fn();
    await expect(synchronizeNhtsaCatalog("communications", directory, { fetcher, now })).rejects.toThrow("read-only");
    expect(fetcher).not.toHaveBeenCalled();
    await expect(importNhtsaPublicCatalog({ kind: "communications", directory, files: ["missing.tsv"], sourceAsOf: "2026-12-22", now })).rejects.toThrow("read-only");
    expect(await readFile(state, "utf8")).toBe(before);
  });
  it("persists and deduplicates concurrent manual requests; processes both through an explicit worker", async () => {
    const directory = await fixture(); const now = clock();
    await Promise.all([
      queueNhtsaSync({ kind: "all", actorId: manager, directory, now }),
      queueNhtsaSync({ kind: "communications", actorId: manager, directory, now }),
    ]);
    expect((await getNhtsaSyncOverview(directory, now)).jobs).toHaveLength(2);
    const result = await runNhtsaSyncWorker({ directory, now, runner });
    expect(result).toMatchObject({ processed: 2, failed: 0, overview: { worker: { status: "HEALTHY" }, jobs: [{ status: "SUCCEEDED" }, { status: "SUCCEEDED" }] } });
    expect(runner).toHaveBeenCalledTimes(2);
    expect((await getNhtsaSyncOverview(directory, clock("2026-12-23T15:06:00Z"))).worker.status).toBe("STALE");
    expect((await getNhtsaSyncOverview(directory, now)).sources[0].status).toBe("NOT_IMPORTED"); // fake runner must not invent active catalog
  });
  it("keeps state compact even when the importer returns a large manifest, and reads legacy trial state", async () => {
    const directory = await fixture(), now = clock();
    await queueNhtsaSync({ kind: "all", actorId: manager, directory, now });
    const full = { ...await runner(), shards: Array.from({ length: 53_000 }, () => "a".repeat(64)) };
    const pass = await runNhtsaSyncWorker({ directory, now, runner: async () => full });
    expect(pass.processed).toBe(2);
    const path = join(directory, ".sync", "state.json");
    const data = await readFile(path, "utf8");
    expect(data.length).toBeLessThan(10_000);
    expect(data).not.toContain("shards");
    const legacy = JSON.parse(data); legacy.jobs[0].result = full;
    await writeFile(path, JSON.stringify(legacy));
    expect((await getNhtsaSyncOverview(directory, now)).jobs[0].result).not.toHaveProperty("shards");
    await runNhtsaSyncWorker({ directory, now, runner });
    expect((await readFile(path, "utf8")).length).toBeLessThan(10_000);
  });
  it("schedules once per Chicago calendar day, continues across DST-independent date boundary, and can be disabled", async () => {
    const directory = await fixture();
    const now = clock("2026-12-23T05:59:00Z"); // Dec 22 23:59 CST
    await setNhtsaSyncSchedule({ enabled: true, actorId: manager, directory, now });
    expect((await runNhtsaSyncWorker({ directory, now, runner })).processed).toBe(2);
    expect((await runNhtsaSyncWorker({ directory, now, runner })).processed).toBe(0);
    const next = clock("2026-12-23T06:01:00Z"); // Dec 23 00:01 CST
    expect((await runNhtsaSyncWorker({ directory, now: next, runner })).processed).toBe(2);
    await setNhtsaSyncSchedule({ enabled: false, actorId: manager, directory, now: next });
    expect((await runNhtsaSyncWorker({ directory, now: clock("2026-12-24T06:01:00Z"), runner })).processed).toBe(0);
  });
  it("records failed attempts without replacing prior catalog and permits deliberate retry", async () => {
    const directory = await fixture(), now = clock();
    const source = join(directory, "fixture.tsv");
    await writeFile(source, ["PE26001", "EXAMPLE", "ONE", "2024", "FUEL", "Example Motors", "20260110", "", "", "Investigation", "Example summary"].join("\t"));
    const manifest = await importNhtsaPublicCatalog({ kind: "investigations", files: [source], directory, sourceAsOf: "2026-12-20", now });
    await queueNhtsaSync({ kind: "investigations", actorId: manager, directory, now });
    const failed = await runNhtsaSyncWorker({ directory, now, runner: async () => { throw new Error("fixture failure"); } });
    expect(failed).toMatchObject({ processed: 1, failed: 1, overview: { jobs: [{ status: "FAILED" }] } });
    expect(failed.overview.sources[1]).toMatchObject({ status: "AVAILABLE", generation: manifest.generation, uniqueRecords: 1 });
    await queueNhtsaSync({ kind: "investigations", actorId: manager, directory, now });
    expect((await runNhtsaSyncWorker({ directory, now, runner })).processed).toBe(1);
  });
  it("records recognized source failure reasons without exposing arbitrary error messages", async () => {
    const directory = await fixture(), now = clock();
    await queueNhtsaSync({ kind: "all", actorId: manager, directory, now });
    const result = await runNhtsaSyncWorker({ directory, now, runner: async kind => {
      throw new Error(kind === "communications" ? "Official NHTSA source download failed." : "Private fixture path and credentials");
    } });
    expect(result.overview.jobs.find(job => job.kind === "communications")?.error).toBe("Official NHTSA source download failed.");
    expect(result.overview.jobs.find(job => job.kind === "investigations")?.error).not.toContain("Private");
  });
  it("rejects overlapping passes and recovery of an active worker", async () => {
    const directory = await fixture(), now = clock();
    await queueNhtsaSync({ kind: "communications", actorId: manager, directory, now });
    let release!: () => void; let entered!: () => void;
    const blocking = new Promise<void>(resolve => { release = resolve; });
    const running = new Promise<void>(resolve => { entered = resolve; });
    const pass = runNhtsaSyncWorker({ directory, now, runner: async () => { entered(); await blocking; return runner(); } });
    await running;
    expect((await getNhtsaSyncOverview(directory, now)).worker.status).toBe("RUNNING");
    await expect(runNhtsaSyncWorker({ directory, now, runner })).rejects.toMatchObject({ status: 409 });
    await expect(runNhtsaSyncWorker({ directory, now, runner, recover: true })).rejects.toMatchObject({ status: 409 });
    release(); await pass;
  });
  it("requires explicit recovery of an orphaned lock and records an interruption without automatically replaying it", async () => {
    const directory = await fixture(), now = clock();
    await queueNhtsaSync({ kind: "communications", actorId: manager, directory, now });
    const path = join(directory, ".sync", "state.json");
    const state = JSON.parse(await readFile(path, "utf8"));
    state.workerToken = "abandoned"; state.heartbeatAt = "2026-12-23T12:00:00Z";
    state.jobs[0].status = "RUNNING"; state.jobs[0].startedAt = state.heartbeatAt;
    await writeFile(path, JSON.stringify(state));
    await writeFile(join(directory, ".sync", "worker.lock"), JSON.stringify({ token: "abandoned", pid: 2147483647, host: "old-host", startedAt: state.heartbeatAt }));
    expect((await getNhtsaSyncOverview(directory, now)).worker.status).toBe("RECOVERY_REQUIRED");
    await expect(queueNhtsaSync({ kind: "investigations", actorId: manager, directory, now })).rejects.toMatchObject({ status: 409 });
    await expect(runNhtsaSyncWorker({ directory, now, runner })).rejects.toMatchObject({ status: 409 });
    const recovery = await runNhtsaSyncWorker({ directory, now, runner, recover: true });
    expect(recovery).toMatchObject({ processed: 0, overview: { worker: { status: "HEALTHY" }, jobs: [{ status: "INTERRUPTED" }] } });
    expect(runner).not.toHaveBeenCalled();
  });
});
