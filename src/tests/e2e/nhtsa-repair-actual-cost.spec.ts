import {readFileSync} from "node:fs";
import {expect,test} from "@playwright/test";

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER!=="1","Requires isolated synthetic repair fixture.");
if(process.env.RUN_NHTSA_PHASE2_BROWSER==="1"){
 const u=new URL(process.env.PLAYWRIGHT_BASE_URL??"http://invalid");
 if(u.protocol!=="http:"||u.hostname!=="127.0.0.1"||u.port!==process.env.NHTSA_TEST_PORT||!u.port||u.port==="3000"||process.env.PLAYWRIGHT_SKIP_WEB_SERVER!=="1")throw new Error("Use isolated synthetic fixture only.");
}
test("manager reconciles actual direct costs on synthetic RO and staff access is blocked",async({browser,baseURL})=>{
 test.setTimeout(180000);
 const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8")) as {adminToken:string;collectorToken:string};
 const origin=new URL(baseURL!).origin,path="/diagnostics/repair-cost/syn-effectiveness-ro",ctx=await browser.newContext({serviceWorkers:"block",viewport:{width:1366,height:900}});
 try{
  await ctx.route("**/*",r=>{const url=new URL(r.request().url());return url.origin===origin&&(r.request().method()==="GET"||(r.request().method()==="POST"&&url.pathname===path))?r.continue():r.abort();});
  await ctx.route("**/api/coo-workbook/rhythm",r=>r.fulfill({status:200,json:{boardDate:"2026-12-23",workbookId:"synthetic-review",operatingRhythm:{startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"}}}}));
  await ctx.addCookies([{name:"dispatch-board-session",value:fixture.adminToken,url:origin}]);
  const page=await ctx.newPage();page.setDefaultTimeout(45000);
  await page.goto(path);await expect(page.getByRole("heading",{name:"Actual repair cost",exact:true})).toBeVisible();
  const preparation=page.getByText("Prepare costs from repair records",{exact:true});
  if(!(await page.getByRole("button",{name:"Use labor calculation"}).isVisible()))await preparation.click();
  await page.getByLabel(/Cost rate for/).fill("30");
  await page.getByRole("button",{name:"Use labor calculation"}).click();
  await expect(page.locator('input[name="labor"]')).toHaveValue("45.00");
  await page.locator('input[name="laborReference"]').fill("Synthetic payroll allocation A");
  await page.getByRole("button",{name:"Use parts candidate"}).click();
  await expect(page.locator('input[name="parts"]')).toHaveValue("65.00");
  await page.getByRole("button",{name:"Use vendor candidate"}).click();
  await expect(page.locator('input[name="vendor"]')).toHaveValue("20.00");
  await page.screenshot({path:test.info().outputPath("source-preparation-desktop.png"),fullPage:true,caret:"initial"});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:test.info().outputPath("source-preparation-mobile.png"),fullPage:true,caret:"initial"});
  await page.setViewportSize({width:1366,height:900});
  for(const [name,value,reference] of [["other","0","No other costs"],["warranty","10","Synthetic warranty portion"]]){
   await page.locator('input[name="'+name+'"]').fill(value);await page.locator('input[name="'+name+'Reference"]').fill(reference);
  }
  const budget=page.getByText("Parts budget (optional)",{exact:true});if(!(await page.locator('input[name="partsBudget"]').isVisible()))await budget.click();
  await page.locator('input[name="partsBudget"]').fill("60");await page.locator('input[name="partsBudgetReference"]').fill("Synthetic budget");
  await page.getByRole("checkbox",{name:/reviewed the evidence/}).check();await page.getByRole("button",{name:"Save verified costs"}).click();
  await expect(page.getByRole("status").filter({hasText:"Cost review saved"})).toBeVisible();
  await expect(page.getByText("$130.00",{exact:true}).first()).toBeVisible();await expect(page.getByText("$150.00",{exact:true})).toBeVisible();
  await page.reload();await expect(page.getByText("$150.00",{exact:true})).toBeVisible();
  await page.getByText("Evidence",{exact:true}).first().click();
  await expect(page.getByText("Prepared from repair records",{exact:true}).first()).toBeVisible();
  await page.screenshot({path:test.info().outputPath("actual-cost-desktop.png"),fullPage:true,caret:"initial"});
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:test.info().outputPath("actual-cost-mobile.png"),fullPage:true,caret:"initial"});
  await page.goto("/diagnostics/repair-cost");
  await expect(page.getByRole("heading",{name:"Verified direct cost breakdown"})).toBeVisible();
  await page.screenshot({path:test.info().outputPath("actual-cost-register-mobile.png"),fullPage:true,caret:"initial"});
  await page.setViewportSize({width:1366,height:900});await page.screenshot({path:test.info().outputPath("actual-cost-register-desktop.png"),fullPage:true,caret:"initial"});
  const row=page.getByRole("row").filter({hasText:"SYN-EFFECTIVENESS-RO"});
  await expect(row).toContainText("Contribution $150.00");await expect(row).toContainText("Parts over budget $5.00");
  await ctx.clearCookies();await ctx.addCookies([{name:"dispatch-board-session",value:fixture.collectorToken,url:origin}]);await page.goto(path);
  await expect(page.getByText("Repair order unavailable or management access required.")).toBeVisible();await expect(page.getByRole("button",{name:"Save verified costs"})).toHaveCount(0);
 }finally{await ctx.close();}
});
