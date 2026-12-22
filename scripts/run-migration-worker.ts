import { prisma } from "../src/server/db/client";
import { runMigrationWorker } from "../src/server/migration/import-jobs";

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] !== "--execute") throw new Error("Explicit --execute required.");
  // One bounded pass, intended for an approved scheduler. The service reloads
  // each original submitter's permissions and validates only its organization.
  console.log(JSON.stringify(await runMigrationWorker({ limit: 10 })));
}
main().catch(() => {
  console.error("Migration validation worker did not complete. Verify database health and configured workspace access.");
  process.exitCode = 1;
}).finally(async () => { await prisma.$disconnect(); });
