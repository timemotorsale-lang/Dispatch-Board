import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { test, expect as baseExpect } from "@playwright/test";
const expect = baseExpect.configure({ timeout: 30_000 });

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER !== "1", "Requires a synthetic NHTSA fixture and explicitly selected isolated app server.");
if (process.env.RUN_NHTSA_PHASE2_BROWSER === "1") {
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://invalid");
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== process.env.NHTSA_TEST_PORT || !url.port || url.port === "3000" || process.env.PLAYWRIGHT_SKIP_WEB_SERVER !== "1") throw new Error("Use an isolated NHTSA fixture server.");
}
test("catalog matching, VIN review and case evidence persist without implying diagnosis", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const fixture = JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!, "utf8")) as { adminToken: string; collectorToken: string; techToken: string };
  const origin = new URL(baseURL!).origin;
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    const allowedWrite = url.pathname === "/api/service-intake/safety-intelligence" || /^\/api\/vehicles\/synthetic-clarity-(generic|verified)\/intelligence-reviews$/.test(url.pathname);
    return url.origin === origin && (route.request().method() === "GET" || (route.request().method() === "POST" && allowedWrite)) ? route.continue() : route.abort();
  });
  await context.route("**/api/coo-workbook/rhythm", route => route.fulfill({ status: 200, json: { boardDate:"2026-12-23", workbookId:"synthetic-review", operatingRhythm:{ startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"} } } }));
  await context.addCookies([{name:"dispatch-board-session",value:fixture.adminToken,url:origin}]);
  const page = await context.newPage();
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  const marker = `SYN-${randomUUID()}`;
  try {
    await page.goto("/administration/data-migration/nhtsa/catalog-coverage");
    await expect(page.getByRole("heading",{name:"Catalog Coverage & Matching"})).toBeVisible();
    await expect(page.getByRole("row").filter({hasText:"SYN-NHTSA-1"})).toContainText("Confirm configuration");
    await expect(page.getByRole("row").filter({hasText:"SYN-NHTSA-2"})).toContainText("Matched");
    for (const width of [1366,390]) {
      await page.setViewportSize({width,height:900});
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
      await page.screenshot({path:test.info().outputPath(`coverage-${width}.png`),fullPage:true});
    }
    await page.getByRole("textbox",{name:"Search vehicles"}).fill("SYN-NHTSA-2"); await page.getByRole("button",{name:"Search",exact:true}).click();
    await expect(page.getByRole("row").filter({hasText:"SYN-NHTSA-2"})).toBeVisible(); await expect(page.getByRole("row").filter({hasText:"SYN-NHTSA-1"})).toHaveCount(0);
    await page.goto("/vehicles/360/synthetic-clarity-generic?section=safety");
    const catalog = page.getByRole("region",{name:"Manufacturer communications and defect investigations"});
    await expect(catalog.getByText("Confirm vehicle configuration")).toBeVisible();
    await catalog.getByLabel("Vehicle variant").selectOption("PHEV"); await catalog.getByRole("button",{name:"Confirm & search"}).click();
    await expect(catalog.getByText("Catalog model: CLARITY PLUG-IN HYBRID")).toBeVisible();
    await expect(catalog.getByText(/Bulletins & manufacturer notices\s+18/)).toBeVisible();
    await catalog.getByPlaceholder("Bulletin #, symptom, DTC").fill("battery"); await catalog.getByRole("button",{name:"Search",exact:true}).click();
    await expect(catalog.getByText(/Results for .battery./)).toBeVisible();
    await expect(catalog.getByText(/Bulletins & manufacturer notices\s+2/)).toBeVisible();
    await catalog.getByRole("button",{name:"Change variant"}).click(); await catalog.getByLabel("Vehicle variant").selectOption("BEV"); await catalog.getByRole("button",{name:"Confirm & search"}).click();
    await expect(catalog.getByText("Catalog model: CLARITY ELECTRIC")).toBeVisible();
    await expect(catalog.getByText(/Bulletins & manufacturer notices\s+12/)).toBeVisible();
    await page.goto("/vehicles/360/synthetic-clarity-verified?section=safety");
    await expect(catalog.getByText("Catalog model: CLARITY PLUG-IN HYBRID")).toBeVisible();
    await expect(catalog.getByText(/VIN-derived configuration/)).toBeVisible();
    const review = page.getByRole("region",{name:"VIN verification and referrals"});
    await review.getByLabel("Outcome").selectOption("UNDETERMINED");
    await review.getByLabel("Campaign or dealer reference").fill(marker); await review.getByLabel("Source evidence and next action").fill("Synthetic external evidence; no repair authorization.");
    await review.getByRole("button",{name:"Record review"}).click(); await expect(review.getByRole("status")).toContainText("Review saved.");
    await page.reload(); await expect(review.getByText(marker,{exact:true})).toBeVisible();
    const endpoint = `${origin}/api/vehicles/synthetic-clarity-verified/intelligence-reviews`;
    const auth = await (await context.request.get(endpoint)).json();
    const payload={id:randomUUID(),kind:"RECALL_CHECK",status:"UNDETERMINED",source:"OEM_DEALER",reference:`${marker}-retry`,notes:"Synthetic retry",expectedVin:auth.vehicleVin,expectedVehicleVersion:auth.vehicleVersion};
    for(let i=0;i<2;i++){const response=await context.request.post(endpoint,{data:payload});expect(response.status()).toBe(200);const saved=await response.json();expect(saved.rows.filter((row:{reference:string})=>row.reference===payload.reference)).toHaveLength(1);}
    expect((await context.request.post(endpoint,{data:{...payload,notes:"changed"}})).status()).toBe(400);
    expect((await context.request.post(endpoint,{data:{...payload,id:randomUUID(),expectedVin:"SYNTHETIC-OLD-VIN"}})).status()).toBe(400);
    await context.clearCookies(); await context.addCookies([{name:"dispatch-board-session",value:fixture.techToken,url:origin}]);
    await page.goto("/diagnostics/cases/syn-nhtsa-case/troubleshooting");
    await page.getByText("TSB / Service Bulletins",{exact:true}).first().click();
    await expect(catalog.getByText("Catalog model: CLARITY PLUG-IN HYBRID")).toBeVisible();
    await catalog.getByPlaceholder("Bulletin #, symptom, DTC").fill("battery"); await catalog.getByRole("button",{name:"Search",exact:true}).click(); await expect(catalog.getByText(/Results for .battery./)).toBeVisible();
    await catalog.getByRole("button",{name:"Select research lead"}).first().click();
    const history=page.getByRole("region",{name:"Diagnostic research history"});
    await history.getByLabel("Why this lead matters / next test").fill(`${marker}-lead`); await history.getByRole("button",{name:"Save research lead"}).click(); await expect(history.getByRole("status")).toContainText("Review saved.");
    await page.reload(); await page.getByText("TSB / Service Bulletins",{exact:true}).first().click(); await expect(history.getByText(`${marker}-lead`,{exact:true})).toBeVisible();
    await context.clearCookies(); await context.addCookies([{name:"dispatch-board-session",value:fixture.collectorToken,url:origin}]);
    expect((await context.request.get(`${endpoint}?caseId=syn-nhtsa-case`)).status()).toBe(403);
    expect((await context.request.post(endpoint,{data:{...payload,id:randomUUID()}})).status()).toBe(400);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});
