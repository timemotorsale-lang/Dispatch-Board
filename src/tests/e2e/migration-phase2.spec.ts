import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { SUPPLEMENTAL_HEADERS } from "../../features/collections/import/supplemental";

test.skip(process.env.RUN_COLLECTIONS_BROWSER !== "1", "Requires an isolated Collections browser fixture.");

if (process.env.RUN_COLLECTIONS_BROWSER === "1") {
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://invalid");
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.port === "3000" || url.port !== process.env.COLLECTIONS_TEST_PORT || url.username || url.password || url.pathname !== "/" || url.search || url.hash || process.env.PLAYWRIGHT_SKIP_WEB_SERVER !== "1") {
    throw new Error("Migration browser tests require an isolated loopback fixture server.");
  }
}

test("migration workspaces load signed in and fit desktop and phone", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH ?? "tmp/collections/browser-fixture.json", "utf8")) as { adminToken: string; collectorToken: string };
  const context = await browser.newContext({ serviceWorkers: "block" });
  const origin = new URL(baseURL!).origin;
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: { error: "Outside migration fixture." } }));
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.adminToken, url: baseURL! }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const pages = [
    ["/administration/data-migration", /data migration/i, "hub"],
    ["/administration/data-migration/synchronization", /data synchronization center/i, "synchronization"],
    ["/administration/data-migration/exceptions", /exception/i, "exceptions"],
    ["/administration/data-migration/mappings", /mapping/i, "mappings"],
    ["/administration/data-migration/jobs", /import processing|job|background|staging/i, "jobs"],
    ["/collections/reconciliation/customers", /reconcil|identity/i, "identity"],
  ] as const;
  for (const [path, title, name] of pages) {
    await page.setViewportSize({ width: 1366, height: 900 });
    const response = await page.goto(path);
    expect(response?.status(), path).toBeLessThan(400);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible({ timeout: 30_000 });
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const heading = page.getByRole("heading", { level: 1, name: title });
      await expect(heading).toBeVisible();
      const box = await heading.boundingBox();
      expect(box?.x, `${name} heading not clipped on left`).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0), `${name} heading not clipped on right`).toBeLessThanOrEqual(width + 1);
      await page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`), fullPage: true });
    }
    if (name === "synchronization") {
      await expect(page.getByRole("heading", { name: "Source report status" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Financial reconciliation & readiness" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Controlled recovery" })).toBeVisible();
      await expect(page.getByText("Cutover locked", { exact: false }).first()).toBeVisible();
      await expect(page.getByRole("link", { name: "Full cutover packet" })).toBeVisible();
      // At phone width, each table becomes a labeled vertical record list.
      const tables = page.getByRole("table");
      expect(await tables.count()).toBeGreaterThan(3);
      for (const table of await tables.all()) {
        expect(await table.evaluate(el => el.scrollWidth <= el.parentElement!.clientWidth + 1)).toBe(true);
      }
    }
  }
  expect(errors).toEqual([]);
  await context.clearCookies();
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.collectorToken, url: baseURL! }]);
  const forbidden = await page.goto("/administration/data-migration/mappings");
  expect(forbidden?.status()).toBeLessThan(500);
  await expect(page.getByRole("heading", { level: 1, name: /mapping/i })).not.toBeVisible();
  const deniedSync = await page.goto("/administration/data-migration/synchronization");
  expect(deniedSync?.status()).toBeLessThan(500);
  await expect(page.getByRole("heading", { level: 1, name: /data synchronization center/i })).not.toBeVisible();
  await context.close();
});

test("manager saves mapping, stages and processes a deduplicated report, then reviews exceptions", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH ?? "tmp/collections/browser-fixture.json", "utf8")) as { adminToken: string; collectorToken: string };
  const origin = new URL(baseURL!).origin;
  const marker = randomUUID().slice(0, 8);
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: { error: "Outside migration fixture." } }));
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.adminToken, url: baseURL! }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto("/administration/data-migration/mappings");
    const editor = page.locator("form:visible");
    const field = editor.getByLabel("Source header for External Account Id");
    const header = `Synthetic account ${marker}`;
    await field.fill(header);
    await editor.getByLabel("Change reason").fill(`Synthetic browser mapping ${marker}`);
    await editor.getByRole("button", { name: "Save new version" }).click();
    await expect(page.getByRole("status").filter({ hasText: /Company mapping version .* saved/ })).toBeVisible();
    await page.reload();
    await expect(field).toHaveValue(header);
    await expect(page.getByText(`Synthetic browser mapping ${marker}`, { exact: true })).toBeVisible();

    await page.goto("/administration/data-migration/jobs");
    const name = `Synthetic details ${marker} 2026-01-01.csv`;
    const row = page.getByRole("row").filter({ hasText: name });
    const csv = [SUPPLEMENTAL_HEADERS.join(","), [marker, "2026-01-01", "CLOSED", "Synthetic", "Browser", "STK", ...Array(14).fill("")].join(",")].join("\n");
    const queue = async (revalidate = false) => {
      await page.getByLabel("Report profile").selectOption("SUPPLEMENTARY");
      await page.getByLabel("Original report").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(csv) });
      await page.getByLabel("Revalidate a previously completed validation").setChecked(revalidate);
      await page.getByRole("button", { name: "Queue validation" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Report validation:" })).toBeVisible();
    };
    await queue();
    await expect(row).toContainText("Queued");
    await queue();
    await expect(row).toHaveCount(1);
    await page.getByRole("button", { name: "Process next job" }).click();
    await expect(row).toContainText("Ready for review");
    await expect(row).toContainText("1 historical");
    await page.reload();
    await expect(row).toContainText("Ready for review");
    await queue(true);
    await expect(row).toContainText("Queued");
    await row.getByRole("button", { name: "Cancel" }).click();
    await expect(row).toContainText("Cancelled");
    await page.reload();
    await expect(row).toContainText("Cancelled");
    await expect(row).toHaveCount(1);

    await page.goto("/administration/data-migration/exceptions");
    await page.getByRole("button", { name: "Scan recent receipts" }).click();
    await expect(page.getByText(/Added \d+ exceptions; verified \d+ recoveries/)).toBeVisible();
    await page.getByLabel("Find exception").fill(marker);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await expect(page.getByText("No exceptions match these filters.", { exact: false })).toBeVisible();
    await page.goto("/collections/reconciliation/customers");
    await page.getByLabel("Search active accounts").fill(marker);
    await expect(page.getByRole("status")).toContainText("0 matching active accounts");
    expect(errors).toEqual([]);
  } finally { await context.close(); }
  const collector = await browser.newContext({ serviceWorkers: "block" });
  try {
    await collector.addCookies([{ name: "dispatch-board-session", value: fixture.collectorToken, url: baseURL! }]);
    const denied = await collector.request.post(`${origin}/api/collections/migration-mappings`, { headers: { origin }, data: { profile: "CONTRACTS", expectedVersion: 0, columnMap: {}, reason: "Synthetic access check" } });
    expect(denied.status()).toBe(403);
    expect((await collector.request.get(`${origin}/api/migration/jobs`)).status()).toBe(403);
  } finally { await collector.close(); }
});
