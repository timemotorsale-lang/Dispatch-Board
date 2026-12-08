// This preload runs in both the local Next CLI and its forked dev worker.
// The owning review launcher refreshes a unique lease while it is running.
const fs = process.getBuiltinModule("node:fs");
const lease = process.env.DISPATCH_LOCAL_REVIEW_LEASE;

if (lease) {
  setInterval(() => {
    try {
      if (Date.now() - fs.statSync(lease).mtimeMs <= 30_000) return;
    } catch {
      // A removed or inaccessible lease means the supervisor stopped.
    }
    process.exit(0);
  }, 500).unref();
}
