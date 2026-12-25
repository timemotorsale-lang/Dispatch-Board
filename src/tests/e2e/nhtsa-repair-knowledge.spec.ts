import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER !== "1", "Requires isolated synthetic NHTSA fixture.");
if (process.env.RUN_NHTSA_PHASE2_BROWSER === "1") {
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://invalid");
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== process.env.NHTSA_TEST_PORT || !url.port || url.port === "3000" || process.env.PLAYWRIGHT_SKIP_WEB_SERVER !== "1") throw new Error("Use an isolated NHTSA fixture server.");
}
test("repair knowledge navigation, real empty history, mobile layout and authorization", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const check = expect.configure({ timeout: 30_000 });
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!, "utf8")) as { adminToken: string; collectorToken: string };
  const origin = new URL(baseURL!).origin;
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1366, height: 900 } });
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET" ? route.continue() : route.abort());
    await context.route("**/api/coo-workbook/rhythm", route => route.fulfill({ status: 200, json: { boardDate: "2026-12-23", workbookId: "synthetic-review", operatingRhythm: { startTheDay: { complete: true, state: "COMPLETE" }, endTheDay: { state: "QUIET" } } } }));
    await context.addCookies([{ name: "dispatch-board-session", value: fixture.adminToken, url: origin }]);
    const page = await context.newPage();
    await page.goto("/diagnostics/cases/syn-nhtsa-case/troubleshooting");
    await page.getByRole("link", { name: "Repeat repairs & verified knowledge" }).click();
    await check(page.getByRole("heading", { name: "Repair knowledge", exact: true })).toBeVisible();
    await check(page.getByText("Possible repeat orders")).toBeVisible({ timeout: 60_000 });
    await check(page.getByText("Verified repair library")).toBeVisible();
    await check(page.getByText("No qualifying verified cases found in the reviewed records.")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("repair-knowledge-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await check(page.getByText("Possible repeat orders")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("repair-knowledge-mobile.png"), fullPage: true });
    await page.getByRole("link", { name: "Back to case" }).click();
    await check(page).toHaveURL(/\/diagnostics\/cases\/syn-nhtsa-case$/);
    await check(page.getByRole("link", { name: "Repair knowledge", exact: true })).toBeVisible();
    await context.clearCookies();
    await context.addCookies([{ name: "dispatch-board-session", value: fixture.collectorToken, url: origin }]);
    await page.goto("/diagnostics/cases/syn-nhtsa-case/repair-knowledge");
    await check(page.getByText("Possible repeat orders")).toHaveCount(0);
    await check(page.getByText("Repair knowledge is unavailable for this case.")).toBeVisible();
  } finally { await context.close(); }
});
