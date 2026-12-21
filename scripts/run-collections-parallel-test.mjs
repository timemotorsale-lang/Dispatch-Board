// Run only against an explicitly selected, isolated local Collections fixture database.
// Never load the default database URL from .env or enable live external execution.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

const root = fileURLToPath(new URL("..", import.meta.url));
if (process.platform === "win32" && !["1", "true", "yes"].includes((process.env.POWERSHELL_TELEMETRY_OPTOUT ?? "").toLowerCase())) {
  console.error("Verification requires POWERSHELL_TELEMETRY_OPTOUT=1 in the environment before the PowerShell runtime starts. Restart the terminal/runtime after opting out.");
  process.exit(1);
}
const url = process.env.COLLECTIONS_TEST_DATABASE_URL;
let parsed;
try { parsed = new URL(url ?? ""); } catch { /* fail closed below */ }
if (!parsed || !["postgresql:", "postgres:"].includes(parsed.protocol) || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/^\/[a-z0-9_-]*collections[a-z0-9_-]*(test|fixture|verify)[a-z0-9_-]*$/i.test(parsed.pathname) || [...parsed.searchParams].some(([key, value]) => key !== "schema" || value !== "public")) {
  console.error("Set COLLECTIONS_TEST_DATABASE_URL to an isolated loopback database named for Collections testing (for example dispatch_collections_test). The default application database is never used.");
  process.exit(1);
}

const env = {
  ...process.env,
  DATABASE_URL: url,
  DIRECT_URL: url,
  RUN_COLLECTIONS_DB_TESTS: "1",
  COLLECTIONS_MODULE: "PILOT",
  COLLECTIONS_SMS_SENDING: "DRY_RUN",
  COLLECTIONS_EMAIL_SENDING: "DRY_RUN",
  COLLECTIONS_AI: "OFF",
  NEXT_TELEMETRY_DISABLED: "1",
  CHECKPOINT_DISABLE: "1",
  PRISMA_HIDE_UPDATE_MESSAGE: "1",
  POWERSHELL_TELEMETRY_OPTOUT: "1",
  AUTH_EMAIL_PROVIDER: "console",
  DOCUMENT_LIBRARY_CLOUD_PROVIDER: "",
  DOCUMENT_LIBRARY_LOCAL_STORAGE_ROOT: mkdtempSync(join(tmpdir(), "collections-parallel-docs-"))
};
for (const provider of ["PAYMENTS", "BANKRUPTCY", "REASSIGNED_NUMBERS", "INSURANCE", "GPS", "MAIL", "REPO_NETWORK", "PHONE", "ESIGN", "SKIP_TRACE", "DMS"]) {
  env[`COLLECTIONS_INTEGRATION_${provider}`] = "TEST";
}

const mode = process.argv[2] ?? "test";
if (!['test', 'serve', 'fixture'].includes(mode)) { console.error('Usage: node scripts/run-collections-parallel-test.mjs [test|serve|fixture]'); process.exit(1); }
if (mode === 'serve' && !env.COLLECTIONS_PILOT_USER_IDS?.trim()) { console.error('Set COLLECTIONS_PILOT_USER_IDS to the explicitly authorized synthetic collector IDs.'); process.exit(1); }
const port = process.env.COLLECTIONS_TEST_PORT ?? "3001";
if (mode === 'serve' && (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535 || Number(port) === 3000)) { console.error('Invalid COLLECTIONS_TEST_PORT. Use a separate port other than 3000.'); process.exit(1); }
const args = mode === 'serve'
  ? [join(root, 'node_modules/next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', port]
  : mode === 'fixture' ? [join(root, 'node_modules/tsx/dist/cli.mjs'), join(root, 'scripts/collections-e2e-fixture.ts')]
  : [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--maxWorkers=1', 'src/tests/unit/collections', 'src/tests/integration/collections'];
if (mode === 'serve') {
  env.NEXT_DIST_DIR = `.next-local-review-collections-${port}-${randomUUID()}`;
  env.AUTH_PUBLIC_BASE_URL = `http://127.0.0.1:${port}`;
  env.NEXT_PUBLIC_APP_URL = env.AUTH_PUBLIC_BASE_URL;
}
console.log(`Collections ${mode}: isolated fixture database, provider TEST modes, messaging DRY_RUN. No live activation.`);
const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
if (result.error) { console.error(result.error.message); process.exitCode = 1; }
else process.exitCode = result.status ?? 1;
