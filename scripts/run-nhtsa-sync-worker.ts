/**
 * Run with the same absolute NHTSA_PUBLIC_CATALOG_DIR as the web app.
 * --execute performs one pass; --watch polls each minute until stopped.
 * Configure a supervised service externally; no scheduler is installed automatically.
 * --recover is one-shot, operator-only after confirming the previous worker stopped.
 * Never schedule a recovery command.
 */
import { NHTSA_SYNC_INTERVAL_MS, NhtsaSyncError, runNhtsaSyncWorker } from "../src/server/vehicle-identification/nhtsa-sync-operations";

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== "--execute" || args.slice(1).some(a => !["--watch", "--recover"].includes(a))
    || new Set(args).size !== args.length || (args.includes("--watch") && args.includes("--recover"))) {
    throw new NhtsaSyncError("Use --execute [--watch | --recover].", 400);
  }
  let stopping = false;
  process.once("SIGINT", () => { stopping = true; });
  process.once("SIGTERM", () => { stopping = true; });
  const watch = args.includes("--watch");
  do {
    const result = await runNhtsaSyncWorker({ recover: args.includes("--recover") });
    console.log(JSON.stringify({ processed: result.processed, failed: result.failed, heartbeatAt: result.overview.worker.heartbeatAt }));
    if (result.failed && !watch) process.exitCode = 1;
    if (!watch || stopping) break;
    // Short waits allow a clean service stop without a prolonged shutdown grace period.
    for (let waited = 0; waited < NHTSA_SYNC_INTERVAL_MS && !stopping; waited += 1000) await new Promise(r => setTimeout(r, 1000));
  } while (!stopping);
}
main().catch(error => {
  console.error(error instanceof NhtsaSyncError ? error.message : "NHTSA synchronization worker stopped. Verify configured storage and worker lock.");
  process.exitCode = 1;
});
