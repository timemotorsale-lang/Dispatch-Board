import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { SUPPLEMENTAL_HEADERS } from "../../features/collections/import/supplemental";

test.skip(process.env.RUN_COLLECTIONS_BROWSER !== "1", "Requires a fresh synthetic organization and isolated Collections fixture server.");
if (process.env.RUN_COLLECTIONS_BROWSER === "1") {
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://invalid");
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.port === "3000" || url.port !== process.env.COLLECTIONS_TEST_PORT || url.username || url.password || url.pathname !== "/" || url.search || url.hash || process.env.PLAYWRIGHT_SKIP_WEB_SERVER !== "1") throw new Error("Use an isolated loopback fixture server.");
}

test("manager imports a customer directory and approves eligible supplementary matches", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH ?? "tmp/collections/browser-fixture.json", "utf8")) as { adminToken: string; collectorToken: string };
  const context = await browser.newContext({ serviceWorkers: "block" });
  const origin = new URL(baseURL!).origin;
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: { error: "Outside migration fixture." } }));
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.adminToken, url: baseURL! }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", err => errors.push(err.message));
  try {
    await page.goto("/administration/data-migration");
    await expect(page.getByRole("heading", { name: "Start an import" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Import CRM customers (CSV / Excel)" }).click();
    await expect(page.getByRole("heading", { name: "Import customer directory" })).toBeVisible({ timeout: 30_000 });
    await page.getByLabel("Customer directory file").setInputFiles({ name: "Synthetic customer directory.csv", mimeType: "text/csv", buffer: Buffer.from("Customer Name,Phone,Email,Report Date\nBrowser Fixture Contact,6125550109,browser@example.test,2020-01-01") });
    await page.getByRole("button", { name: "Preview customers" }).click();
    await expect(page.getByRole("button", { name: "Confirm and create 1 customers" })).toBeVisible();
    await page.getByRole("button", { name: "Confirm and create 1 customers" }).click();
    await expect(page.getByRole("heading", { name: /Customer import saved/ })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("link", { name: "Synthetic customer directory.csv" })).toBeVisible();

    await page.goto("/collections/import");
    const row = (id: string, date: string, status: string, first: string, last: string, stock: string) => [id,date,status,first,last,stock,...Array(14).fill("")].map(v => `"${v.replace(/"/g,'""')}"`).join(",");
    const csv = [SUPPLEMENTAL_HEADERS.join(","), row("D-5001","1/15/2025","ACTIVE","Testerson,","Alex","TST101"), row("D-5002","2/15/2025","ACTIVE","Sample,","Bailey","TST102"), row("UNMATCHED","1/15/2025","ACTIVE","Unknown","Test","UNMATCHED"), row("HISTORICAL","1/15/2025","CLOSED","Former","Test","OLD")].join("\n");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const fileName = `Synthetic supplementary ${today}.csv`;
    await page.getByLabel("Source report file").setInputFiles({ name: fileName, mimeType: "text/csv", buffer: Buffer.from(csv) });
    await page.getByRole("button", { name: "Upload and preview" }).click();
    await page.getByRole("button", { name: "Confirm supplementary import" }).click({ timeout: 30_000 });
    const panel = page.locator("#supplementary-import");
    await expect(panel.getByText("2 ready · 0 approved", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Select all 2 eligible matches" }).click();
    await panel.getByRole("button", { name: "Review selected matches" }).click();
    await panel.getByRole("button", { name: "Confirm 2 matches" }).click();
    await expect(panel.getByText("0 ready · 2 approved", { exact: true })).toBeVisible();
    await page.reload();
    await panel.getByRole("button", { name: fileName }).click();
    await expect(panel.getByText("0 ready · 2 approved", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Approved", exact: true }).click();
    await expect(panel.getByText("Match approved", { exact: true })).toHaveCount(2);
    for (const width of [1366, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(panel.getByRole("heading", { name: "Supplementary customer and vehicle details" })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`approved-matches-${width}.png`), fullPage: true });
    }
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});
