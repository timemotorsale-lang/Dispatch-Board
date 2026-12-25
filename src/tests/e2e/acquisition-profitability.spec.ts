import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER!=="1","Requires explicitly selected isolated NHTSA server and synthetic portfolio fixture.");
if(process.env.RUN_NHTSA_PHASE2_BROWSER==="1"){
  const url=new URL(process.env.PLAYWRIGHT_BASE_URL??"http://invalid");
  if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||url.port!==process.env.NHTSA_TEST_PORT||!url.port||["3000","3001"].includes(url.port)||process.env.PLAYWRIGHT_SKIP_WEB_SERVER!=="1")throw new Error("Use an isolated NHTSA fixture server.");
}

test("manager compares inventory history and reviews its evidence; collector cannot access financial records",async({browser,baseURL},testInfo)=>{
  test.setTimeout(120_000);
  const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8")) as {adminToken:string;collectorToken:string};
  const origin=new URL(baseURL!).origin, portfolio="/vehicles/portfolio-intelligence", path=`${portfolio}/profitability`;
  const context=await browser.newContext({serviceWorkers:"block",viewport:{width:1440,height:1000}});
  await context.route("**/*",route=>new URL(route.request().url()).origin===origin&&route.request().method()==="GET"?route.continue():route.abort());
  await context.route("**/api/coo-workbook/rhythm",route=>route.fulfill({status:200,json:{boardDate:"2026-12-23",workbookId:"synthetic-review",operatingRhythm:{startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"}}}}));
  await context.addCookies([{name:"dispatch-board-session",value:fixture.adminToken,url:origin}]);
  const page=await context.newPage();
  try{
    await page.goto(`${portfolio}?location=syn-nhtsa-location&scope=inventory`);
    await expect(page.getByRole("link",{name:"Acquisition profitability"})).toBeVisible({timeout:45_000});
    const unit=page.getByRole("row").filter({hasText:"SYN-PORTFOLIO-UNIT"});
    const comparison=unit.getByRole("link",{name:"Compare history"});
    await expect(comparison).toHaveAttribute("href",/profitability\?location=syn-nhtsa-location&vehicleId=synthetic-clarity-verified/);
    await comparison.click();
    await expect(page.getByRole("heading",{name:"Acquisition profitability"})).toBeVisible({timeout:45_000});
    await expect(page.getByRole("region",{name:"Target vehicle"})).toContainText(/Honda Clarity/i);
    await expect(page.getByRole("region",{name:"Target vehicle"})).toContainText("No comparable history");
    await expect(page.getByRole("region",{name:"History coverage"})).toContainText("Gross coverage");
    await page.getByRole("link",{name:"Clear selection"}).click();
    const table=page.getByRole("region",{name:"Historical vehicle groups"});
    await expect(table.getByRole("heading",{name:/Vehicle comparisons/})).toBeVisible();
    const clarityGroup=table.getByRole("row").filter({hasText:/Honda Clarity/i}).first();
    await expect(clarityGroup).toBeVisible();
    await clarityGroup.getByRole("link",{name:"Review evidence"}).click();
    const details=page.getByRole("region",{name:"Comparable vehicle details"});
    await expect(details.getByRole("heading",{name:/Honda Clarity/i})).toBeVisible();
    await expect(details).toContainText("Historical exposure");
    await expect(details).toContainText("Known-cost gross");
    await expect(details).toContainText("$8,000");
    await expect(details).toContainText("$400");
    await expect(details).toContainText("$200");
    await expect(details).toContainText("$1,600");
    await expect(details).toContainText("6 d");
    await expect(details).toContainText("24 d");
    await expect(details).toContainText(/Electrical/i);
    await expect(details).toContainText(/Workmanship review/i);
    await expect(details).toContainText("Requires completed cost pairs for 3 distinct VINs");
    await page.getByLabel("Proposed purchase price ($)").fill("7000");
    await page.getByRole("button",{name:"Calculate exposure"}).click();
    await expect(page).toHaveURL(/offer=7000/);
    await expect(details).toContainText("Requires comparable verified recon history from 3 distinct VINs");
    await details.getByText(/Source inventory cycles/).click();
    const closed=details.getByRole("row").filter({hasText:"SYN-PROFIT-UNIT-1"});
    await expect(closed).toContainText("$8,000.00");
    await expect(closed).toContainText("$10,000.00");
    await expect(closed).toContainText("$1,600.00");
    await expect(closed.getByRole("link",{name:"SYN-PROFIT-UNIT-1"})).toHaveAttribute("href",/inventoryUnitId=syn-profit-unit-1/);
    await expect(details.getByRole("link",{name:"Vehicle history"}).first()).toBeVisible();
    await expect(details.getByRole("link",{name:"Vehicle history"}).first()).toHaveAttribute("href",/\/vehicles\/360\//);
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:testInfo.outputPath("profitability-desktop.png"),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await expect(details.getByRole("heading",{name:/Honda Clarity/i})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:testInfo.outputPath("profitability-mobile.png"),fullPage:true});
    await page.getByLabel("Search vehicles").fill("SYNTHETIC-NO-MATCH-1234");
    await page.getByRole("button",{name:"Apply"}).click();
    await expect(page.getByText("No comparable history in this selection.")).toBeVisible();
    await context.clearCookies();await context.addCookies([{name:"dispatch-board-session",value:fixture.collectorToken,url:origin}]);
    await page.goto(path);
    await expect(page.getByRole("heading",{name:"Acquisition profitability"})).toHaveCount(0);
    await expect(page.getByRole("region",{name:"History coverage"})).toHaveCount(0);
  }finally{await context.close();}
});
