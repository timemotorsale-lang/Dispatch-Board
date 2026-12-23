/** Operator-controlled import; no production credentials, database writes, or automatic downloads. */
import { importNhtsaPublicCatalog, type NhtsaCatalogKind } from "../src/server/vehicle-identification/nhtsa-public-catalog";

const usage = `Usage: npx tsx scripts/sync-nhtsa-public-catalog.ts --kind communications|investigations --source-as-of YYYY-MM-DD --file <extracted TSV> [--file <TSV> ...] [--directory <path>] --replace

Download official flat files from https://www.nhtsa.gov/nhtsa-datasets-and-apis
Use extracted TSV files following TSBS.txt (14 fields) or INV.txt (11 fields).
Supply ALL desired archive files for this source; --replace publishes a new generation of that source only.
Set NHTSA_PUBLIC_CATALOG_DIR to the same durable directory for the application and import process.
The publication date is the archive's NHTSA update date, not the local import date.
Prior generations remain available for operator recovery. No live or customer data is sent.`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) { console.log(usage); return; }
  let kind: NhtsaCatalogKind | undefined, sourceAsOf: string | undefined, directory: string | undefined, replace = false;
  const files: string[] = [];
  while (args.length) {
    const flag = args.shift();
    if (flag === "--replace") { replace = true; continue; }
    if (!["--kind", "--source-as-of", "--directory", "--file"].includes(flag ?? "")) throw new Error(`Unknown option ${flag}.`);
    const value = args.shift();
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}.`);
    if (flag === "--kind") {
      if (value !== "communications" && value !== "investigations") throw new Error("Invalid source kind.");
      kind = value;
    } else if (flag === "--source-as-of") sourceAsOf = value;
    else if (flag === "--directory") directory = value;
    else files.push(value);
  }
  if (!kind || !sourceAsOf || !files.length || !replace) throw new Error(usage);
  const manifest = await importNhtsaPublicCatalog({ kind, files, sourceAsOf, directory });
  console.log(JSON.stringify({ kind: manifest.kind, generation: manifest.generation, importedAt: manifest.importedAt, sourceAsOf: manifest.sourceAsOf, files: manifest.files, uniqueRecords: manifest.uniqueRecords, totalRows: manifest.totalRows, skippedRows: manifest.skippedRows }, null, 2));
}

main().catch(error => { console.error(error instanceof Error ? error.message : "Catalog import failed."); process.exitCode = 1; });
