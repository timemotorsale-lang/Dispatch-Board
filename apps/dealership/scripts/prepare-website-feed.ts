import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { MAX_WEBSITE_FEED_BYTES, prepareWebsiteFeed } from "../src/lib/prepare-website-feed";

async function main() {
  const [source, output, ...extra] = process.argv.slice(2);
  if (!source || !output || extra.length) throw new Error("Usage: npm run inventory:prepare-website-feed -- <approved-input.json> <new-review-output.json>");
  const configured = process.env.DEALERSHIP_LISTINGS_PATH;
  if (configured) {
    const canonical = async (path: string) => {
      const target = resolve(path);
      const parent = await realpath(dirname(target)).catch(() => dirname(target));
      const normalized = join(parent, basename(target));
      return process.platform === "win32" ? normalized.toLowerCase() : normalized;
    };
    if (await canonical(output) === await canonical(configured)) {
      throw new Error("The review output cannot be the configured website inventory file.");
    }
  }
  const input = await stat(source);
  if (!input.isFile() || input.size > MAX_WEBSITE_FEED_BYTES) throw new Error("Supply a JSON file of at most 5 MB.");
  const raw = await readFile(source);
  if (raw.byteLength > MAX_WEBSITE_FEED_BYTES) throw new Error("Input exceeds 5 MB.");
  const result = prepareWebsiteFeed(JSON.parse(raw.toString("utf8")));
  const payload = JSON.stringify(result) + "\n";
  if (Buffer.byteLength(payload) > MAX_WEBSITE_FEED_BYTES) throw new Error("Prepared output exceeds 5 MB.");
  await writeFile(output, payload, { flag: "wx" });
  console.log(`Prepared ${result.listings.length} website listings for review. Nothing was published.`);
}

main().catch((error: unknown) => {
  if (error instanceof SyntaxError) console.error("Inventory file is not valid JSON.");
  else if (error instanceof Error && "code" in error && error.code === "EEXIST") console.error("Output already exists. Choose a new review filename.");
  else console.error(error instanceof Error ? error.message : "Could not prepare website feed.");
  process.exitCode = 1;
});
