import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER !== "1", "Requires the isolated synthetic NHTSA fixture with saved catalog research.");
if (process.env.RUN_NHTSA_PHASE2_BROWSER === "1") {
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://invalid");
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== process.env.NHTSA_TEST_PORT || !url.port || url.port === "3000" || process.env.PLAYWRIGHT_SKIP_WEB_SERVER !== "1") throw new Error("Use an isolated NHTSA fixture server.");
}

test("saved research follows the same RO through parts, estimates and QC without authorizing or changing work", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!, "utf8")) as { adminToken: string; collectorToken: string; techToken: string };
  const origin = new URL(baseURL!).origin;
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1366, height: 900 } });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET" ? route.continue() : route.abort());
  await context.route("**/api/coo-workbook/rhythm", route => route.fulfill({ status: 200, json: { boardDate:"2026-12-23", workbookId:"synthetic-review", operatingRhythm:{ startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"} } } }));
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.adminToken, url: origin }]);
  const endpoint = `${origin}/api/repair-orders/syn-nhtsa-ro/research`;
  const page = await context.newPage();
  try {
    const response = await context.request.get(endpoint);
    expect(response.status()).toBe(200);
    const research = await response.json();
    expect(research.repairOrderId).toBe("syn-nhtsa-ro");
    expect(research.leads.length).toBeGreaterThan(0);
    expect(research.leads.every((row: { caseId: string }) => row.caseId === "syn-nhtsa-case")).toBe(true);
    expect((await context.request.get(`${endpoint}?caseId=forged&vehicleId=forged`)).status()).toBe(200);
    expect((await context.request.get(`${origin}/api/repair-orders/syn-nhtsa-other-order/research`)).status()).toBe(403);

    const destinations = [
      "/vehicles/repair-workbench?repairOrderId=syn-nhtsa-ro&workflow=shop",
      "/vehicles/parts/workbook?repairOrderId=syn-nhtsa-ro",
      "/vehicles/service-close-parts?repairOrderId=syn-nhtsa-ro&view=recon-task&action=need",
      "/prototype/repair-explorer?repairOrderId=syn-nhtsa-ro",
      "/vehicles/quality-control?repairOrderId=syn-nhtsa-ro",
    ];
    for (const [index, path] of destinations.entries()) {
      await page.goto(path);
      const summary = page.locator("summary").filter({ hasText: "Diagnostic research" });
      await expect(summary).toHaveCount(1, { timeout: 30_000 });
      if (index === 0) {
        await summary.focus();
        await summary.press("Enter");
      } else {
        await summary.click({ timeout: 10_000 });
      }
      const panel = summary.locator("..");
      await expect(panel).toHaveJSProperty("open", true);
      await expect(panel).toContainText(research.leads[0].reference);
      await expect(panel).toContainText("Research only");
      await expect(panel.getByRole("link", { name: "Open diagnostic case (new tab)" })).toHaveAttribute("target", "_blank");
      if (index === 0) {
        const earlier = panel.locator("summary").filter({ hasText: /earlier notes?/ }).first();
        if (await earlier.count()) {
          await earlier.click();
          await expect(earlier.locator("..")).toHaveJSProperty("open", true);
          await earlier.click();
        }
        for (const width of [1366, 390]) {
          await page.setViewportSize({ width, height: 900 });
          expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          await panel.screenshot({ path: test.info().outputPath(`research-${width}.png`) });
        }
        await page.setViewportSize({ width: 1366, height: 900 });
      }
    }
    await page.reload();
    await expect(page.locator("summary").filter({ hasText: "Diagnostic research" })).toHaveCount(1);
    expect(await (await context.request.get(endpoint)).json()).toEqual(research);
    await context.clearCookies();
    await context.addCookies([{ name: "dispatch-board-session", value: fixture.techToken, url: origin }]);
    expect((await context.request.get(endpoint)).status()).toBe(200);
    await context.clearCookies();
    await context.addCookies([{ name: "dispatch-board-session", value: fixture.collectorToken, url: origin }]);
    const denied = await context.request.get(endpoint);
    expect(denied.status()).toBe(403);
    expect(await denied.json()).not.toHaveProperty("leads");
    await context.clearCookies();
    expect((await context.request.get(endpoint)).status()).toBe(401);
  } finally { await context.close(); }
});

test("Vehicle Research opens in the RO, reuses diagnostic cases and returns focus without changing work", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!, "utf8")) as { adminToken: string; collectorToken: string };
  const origin = new URL(baseURL!).origin;
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1366, height: 900 } });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin && route.request().method() === "GET" ? route.continue() : route.abort());
  await context.route("**/api/coo-workbook/rhythm", route => route.fulfill({ status: 200, json: { boardDate:"2026-12-23", workbookId:"synthetic-review", operatingRhythm:{ startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"} } } }));
  await context.addCookies([{ name: "dispatch-board-session", value: fixture.adminToken, url: origin }]);
  const page = await context.newPage();
  const endpoint = `${origin}/api/repair-orders/syn-nhtsa-ro/vehicle-research`;
  const calls: string[] = [];
  page.on("request", request => { if (request.url().startsWith(endpoint)) calls.push(request.url()); });
  try {
    await page.goto("/vehicles/repair-workbench?repairOrderId=syn-nhtsa-ro&workflow=shop");
    const entry = page.getByRole("navigation", { name: "Repair task shortcuts" }).getByRole("button", { name: "Vehicle Research" });
    await expect(entry).toBeVisible({ timeout: 30_000 });
    expect(calls).toHaveLength(0);
    const dialog = page.getByRole("dialog", { name: "Vehicle Research" });
    await expect(async () => {
      if (!await dialog.isVisible()) { await entry.focus(); await page.keyboard.press("Enter"); }
      await expect(dialog).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect(dialog.getByRole("button", { name: "Decode recorded VIN" })).toBeVisible({ timeout: 30_000 });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(url => url === endpoint)).toBe(true);
    await dialog.getByRole("button", { name: "Recalls", exact: true }).click();
    await expect(dialog.getByRole("link", { name: /Official NHTSA recall lookup/ })).toBeVisible();
    await dialog.getByRole("button", { name: "Diagnostics", exact: true }).click();
    await dialog.getByRole("button", { name: "Load this RO’s diagnostic cases" }).click();
    await expect(dialog.getByRole("link", { name: /Open troubleshooting/ })).toHaveAttribute("href", "/diagnostics/cases/syn-nhtsa-case/troubleshooting");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(entry).toBeFocused();
    await page.setViewportSize({ width: 1366, height: 900 });
    const tools = page.locator("summary").filter({ hasText: /^Tools/ }).first();
    await tools.click();
    await page.getByRole("navigation", { name: "Repair order tools" }).getByRole("button", { name: "Vehicle Research" }).click();
    await expect(dialog.getByRole("button", { name: "Decode recorded VIN" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(tools).toBeFocused();
    expect(page.url()).toContain("repairOrderId=syn-nhtsa-ro");
    await context.clearCookies();
    await context.addCookies([{ name: "dispatch-board-session", value: fixture.collectorToken, url: origin }]);
    expect((await context.request.get(endpoint)).status()).toBe(403);
    await context.clearCookies();
    expect((await context.request.get(endpoint)).status()).toBe(401);
  } finally { await context.close(); }
});
