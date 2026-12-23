import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test.skip(process.env.RUN_NHTSA_BROWSER !== "1", "Requires an isolated authenticated application fixture.");

if (process.env.RUN_NHTSA_BROWSER === "1") {
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://invalid");
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.port === "3000" || url.port !== process.env.NHTSA_TEST_PORT || process.env.PLAYWRIGHT_SKIP_WEB_SERVER !== "1") throw new Error("Use an isolated loopback fixture server.");
}
test("manager can navigate the NHTSA workspace, and non-manager access is denied", async ({ browser, baseURL }) => {
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH ?? "tmp/collections/browser-fixture.json", "utf8")) as { adminToken: string; collectorToken: string };
  const context = await browser.newContext({ serviceWorkers: "block" });
  const origin = new URL(baseURL!).origin;
  // Read-only browser gate; block external requests and all browser mutations.
  await context.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET" ? route.continue() : route.abort());
  // Isolate the unrelated system-wide Start The Day reminder in this synthetic fixture.
  // Otherwise the reminder can obscure the workspace and write events during navigation.
  await context.route("**/api/coo-workbook/rhythm", route => route.request().method() === "GET" ? route.fulfill({
    status: 200,
    json: {
      boardDate: "2000-01-01",
      workbookId: "nhtsa-browser-fixture",
      operatingRhythm: { startTheDay: { complete: true, state: "COMPLETE" }, endTheDay: { state: "QUIET" } }
    }
  }) : route.abort());
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.adminToken, url: baseURL! }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/administration/data-migration/synchronization");
  await page.getByRole("link", { name: "NHTSA catalogs" }).click();
  await expect(page.getByRole("heading", { name: "NHTSA Data Synchronization" })).toBeVisible({ timeout: 30_000 });
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole("heading", { name: "Public catalogs" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh status" })).toBeVisible();
    const heading = await page.getByRole("heading", { level: 1 }).boundingBox();
    expect(heading!.x + heading!.width).toBeLessThanOrEqual(width + 1);
    const overflow = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth - window.innerWidth,
      tables: Array.from(document.querySelectorAll("table"), table => table.parentElement!.scrollWidth - table.parentElement!.clientWidth)
    }));
    expect(overflow.page).toBeLessThanOrEqual(1);
    for (const tableOverflow of overflow.tables) expect(tableOverflow).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath(`nhtsa-${width}.png`), fullPage: true });
  }
  expect(errors).toEqual([]);
  await context.clearCookies();
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.collectorToken, url: baseURL! }]);
  await page.goto("/administration/data-migration/nhtsa");
  await expect(page.getByRole("heading", { name: "NHTSA Data Synchronization" })).not.toBeVisible();
  const denied = await page.request.get("/api/administration/data-migration/nhtsa");
  expect(denied.status()).toBe(403);
  await context.close();
});
