import {readFileSync} from "node:fs";
import {expect,test} from "@playwright/test";

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER!=="1","Requires isolated synthetic repair-cost fixture.");
if(process.env.RUN_NHTSA_PHASE2_BROWSER==="1"){
  const u=new URL(process.env.PLAYWRIGHT_BASE_URL??"http://invalid");
  if(u.protocol!=="http:"||u.hostname!=="127.0.0.1"||u.port!==process.env.NHTSA_TEST_PORT||!u.port||u.port==="3000"||process.env.PLAYWRIGHT_SKIP_WEB_SERVER!=="1")throw new Error("Use isolated synthetic fixture only.");
}
test("management cost report reconciles native sales and models labor without changing records",async({browser,baseURL})=>{
  test.setTimeout(120000);const check=expect.configure({timeout:30000});
  const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8")) as {adminToken:string;collectorToken:string};
  const origin=new URL(baseURL!).origin,ctx=await browser.newContext({serviceWorkers:"block",viewport:{width:1366,height:900}});
  try{
    await ctx.route("**/*",r=>new URL(r.request().url()).origin===origin&&r.request().method()==="GET"?r.continue():r.abort());
    await ctx.route("**/api/coo-workbook/rhythm",r=>r.fulfill({status:200,json:{boardDate:"2026-12-23",workbookId:"synthetic-review",operatingRhythm:{startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"}}}}));
    await ctx.addCookies([{name:"dispatch-board-session",value:fixture.adminToken,url:origin}]);
    const page=await ctx.newPage();const runtimeErrors:string[]=[];page.on("pageerror",e=>runtimeErrors.push(e.message));page.on("console",m=>{if(m.type()==="error"&&m.text().includes("A tree hydrated"))runtimeErrors.push(m.text())});page.setDefaultTimeout(30000);await page.goto("/diagnostics");
    await page.getByRole("link",{name:"Repair costs",exact:true}).click();
    await check(page.getByRole("heading",{name:"Repair cost intelligence"})).toBeVisible();
    const row=page.getByRole("row").filter({hasText:"SYN-EFFECTIVENESS-RO"});
    await check(row).toContainText("$280.00");await check(row).toContainText("$60.00");await check(row).toContainText("$220.00");await check(row).toContainText("2.0 h / 1.5 h");await check(row).toContainText("Cost snapshot available");
    await page.getByLabel("Scenario labor cost ($/h, optional)").fill("30");await page.getByRole("button",{name:"Apply",exact:true}).click();
    await check(page.getByRole("heading",{name:"Labor cost scenario · $30.00/h"})).toBeVisible();await check(page.getByText("$175.00",{exact:true})).toBeVisible();
    await page.screenshot({path:test.info().outputPath("repair-cost-desktop.png"),fullPage:true,caret:"initial"});
    await page.setViewportSize({width:390,height:844});await check(page.getByRole("heading",{name:"Repair cost intelligence"})).toBeVisible();await page.screenshot({path:test.info().outputPath("repair-cost-mobile.png"),fullPage:true,caret:"initial"});
    await page.reload();await check(page.getByText("$175.00",{exact:true})).toBeVisible();
    await page.getByLabel("Repair type").selectOption("INVENTORY_RECON");await page.getByRole("button",{name:"Apply",exact:true}).click();await check(page.getByText("Net invoiced sales (pre-tax)")).toHaveCount(0);
    await ctx.clearCookies();await ctx.addCookies([{name:"dispatch-board-session",value:fixture.collectorToken,url:origin}]);await page.goto("/diagnostics/repair-cost");await check(page.getByText("Management and financial access required for this report.")).toBeVisible();
    expect(runtimeErrors).toEqual([]);
  }finally{await ctx.close();}
});
