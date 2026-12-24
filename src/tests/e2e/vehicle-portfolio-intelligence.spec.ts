import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER!=="1","Requires explicitly selected isolated NHTSA server and synthetic portfolio fixture.");
if(process.env.RUN_NHTSA_PHASE2_BROWSER==="1"){
  const url=new URL(process.env.PLAYWRIGHT_BASE_URL??"http://invalid");
  if(url.protocol!=="http:" || url.hostname!=="127.0.0.1" || url.port!==process.env.NHTSA_TEST_PORT || !url.port || ["3000","3001"].includes(url.port) || process.env.PLAYWRIGHT_SKIP_WEB_SERVER!=="1")throw new Error("Use an isolated NHTSA fixture server.");
}
test("manager reviews scoped portfolio evidence and follows exact records, with nonmanager denied",async({browser,baseURL},testInfo)=>{
  test.setTimeout(120_000);
  const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8")) as {adminToken:string;collectorToken:string};
  const origin=new URL(baseURL!).origin, path="/vehicles/portfolio-intelligence";
  const context=await browser.newContext({serviceWorkers:"block",viewport:{width:1440,height:1000}});
  await context.route("**/*",route=>new URL(route.request().url()).origin===origin && route.request().method()==="GET"?route.continue():route.abort());
  await context.route("**/api/coo-workbook/rhythm",route=>route.fulfill({status:200,json:{boardDate:"2026-12-23",workbookId:"synthetic-review",operatingRhythm:{startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"}}}}));
  await context.addCookies([{name:"dispatch-board-session",value:fixture.adminToken,url:origin}]);
  const page=await context.newPage();
  try{
    await page.goto(`${path}?location=syn-nhtsa-location`);
    await expect(page.getByRole("heading",{name:"Portfolio intelligence"})).toBeVisible({timeout:45_000});
    const cases=page.getByRole("region",{name:"Portfolio worklist"});
    const row=cases.getByRole("row").filter({hasText:"SYN-NHTSA-1"});
    await expect(row).toContainText("Review identity");
    await expect(row.getByRole("link",{name:"Open acquisition case"})).toHaveAttribute("href",/caseId=syn-portfolio-case&vehicleId=synthetic-clarity-generic/);
    await expect(page.getByRole("region",{name:"Catalog source freshness"})).toContainText("Manufacturer communications");
    await page.getByRole("link",{name:"Open inventory",exact:true}).click();
    const inventory=cases.getByRole("row").filter({hasText:"SYN-PORTFOLIO-UNIT"});
    await expect(inventory).toContainText("CLARITY PLUG-IN HYBRID");
    await expect(inventory.getByRole("link",{name:"Open inventory unit"})).toHaveAttribute("href",/inventoryUnitId=syn-portfolio-unit/);
    await expect(inventory.getByRole("link",{name:"Review safety"})).toHaveAttribute("href",/synthetic-clarity-verified\?section=safety&returnTo=/);
    await page.screenshot({path:testInfo.outputPath("portfolio-desktop.png"),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await expect(inventory.getByRole("link",{name:"Review safety"})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({path:testInfo.outputPath("portfolio-mobile.png"),fullPage:true});
    await context.clearCookies();await context.addCookies([{name:"dispatch-board-session",value:fixture.collectorToken,url:origin}]);
    await page.goto(path);
    await expect(page.getByRole("heading",{name:"Portfolio intelligence"})).toHaveCount(0);
    await expect(page.getByText("SYN-PORTFOLIO-UNIT",{exact:true})).toHaveCount(0);
  }finally{await context.close();}
});
