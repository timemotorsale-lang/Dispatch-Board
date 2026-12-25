import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const helper = resolve("deploy/docker/scripts/collections-activation.py");
const python = process.platform === "win32" ? "python" : "python3";
let root: string;
let config: string;
const run = (...args: string[]) => spawnSync(python, [helper, ...args], { encoding: "utf8" });

describe("production Collections configuration isolation", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "collections-activation-"));
    config = join(root, "private", "collections-activation.env");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("preserves original host configuration when no managed setting exists", () => {
    const result = run("read", config);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("PRESERVE");
    expect(existsSync(config)).toBe(false);
  });

  it("prepares without activation and persists only the approved mode after success", () => {
    expect(run("prepare", config, "LIVE").status).toBe(0);
    expect(existsSync(config)).toBe(false);
    expect(run("write", config, "LIVE").status).toBe(0);
    expect(readFileSync(config, "utf8")).toBe("COLLECTIONS_MODULE=LIVE\nCOLLECTIONS_SMS_SENDING=OFF\nCOLLECTIONS_EMAIL_SENDING=OFF\n");
    expect(run("read", config).stdout.trim()).toBe("LIVE");
    if (process.platform !== "win32") expect(statSync(config).mode & 0o077).toBe(0);
    expect(run("prepare", config, "OFF").status).toBe(0);
    const staged = run("candidate", config, "OFF");
    expect(staged.status).toBe(0);
    const candidate = staged.stdout.trim();
    expect(readFileSync(candidate, "utf8")).toContain("COLLECTIONS_MODULE=OFF");
    expect(run("read", config).stdout.trim()).toBe("LIVE");
    rmSync(candidate);
    expect(run("read", config).stdout.trim()).toBe("LIVE");
    expect(run("write", config, "OFF").status).toBe(0);
    expect(run("read", config).stdout.trim()).toBe("OFF");
  });

  it("rejects invalid requests and malformed persisted values without overwriting them", () => {
    expect(run("write", config, "YES").status).not.toBe(0);
    expect(existsSync(config)).toBe(false);
    expect(run("write", config, "REVIEW").status).toBe(0);
    const invalid = "COLLECTIONS_MODULE=LIVE\nCOLLECTIONS_SMS_SENDING=LIVE\n";
    writeFileSync(config, invalid);
    const rejected = run("write", config, "LIVE");
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).not.toContain(invalid);
    expect(readFileSync(config, "utf8")).toBe(invalid);
  });
});
