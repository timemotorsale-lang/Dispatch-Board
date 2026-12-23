import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test.skip(process.env.RUN_NHTSA_PHASE2_BROWSER !== "1", "Requires isolated synthetic NHTSA fixture with repair effectiveness records.");
if(process.env.RUN_NHTSA_PHASE2_BROWSER==="1"){
  const u=new URL(process.env.PLAYWRIGHT_BASE_URL??"http://invalid");
  if(u.protocol!=="http:"||u.hostname!=="127.0.0.1"||u.port!==process.env.NHTSA_TEST_PORT||!u.port||u.port==="3000"||process.env.PLAYWRIGHT_SKIP_WEB_SERVER!=="1") throw new Error("Use isolated synthetic fixture only.");
}
test("management reads mature cohorts, searches closed order, and records a return",async({browser,baseURL})=>{
  test.setTimeout(180000);
  const check=expect.configure({timeout:30000});
  const fixture=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8")) as {adminToken:string;collectorToken:string};
  const origin=new URL(baseURL!).origin,ctx=await browser.newContext({serviceWorkers:"block",viewport:{width:1366,height:900}});
  try{
    await ctx.route("**/*",r=>{const u=new URL(r.request().url());return u.origin===origin&&(r.request().method()==="GET"||u.pathname==="/api/repair-jobs/syn-eff-job/comeback"||/^\/api\/comebacks\/[^/]+\/transition$/.test(u.pathname))?r.continue():r.abort()});
    await ctx.route("**/api/coo-workbook/rhythm",r=>r.fulfill({status:200,json:{boardDate:"2026-12-23",workbookId:"synthetic-review",operatingRhythm:{startTheDay:{complete:true,state:"COMPLETE"},endTheDay:{state:"QUIET"}}}}));
    await ctx.addCookies([{name:"dispatch-board-session",value:fixture.adminToken,url:origin}]);
    const page=await ctx.newPage();
    page.setDefaultTimeout(30000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto("/diagnostics");
    await page.getByRole("link",{name:"Repair effectiveness"}).click();
    await check(page.getByRole("heading",{name:"Repair effectiveness",exact:true})).toBeVisible();
    await check(page.getByRole("heading",{name:"Returns after completed repair"})).toBeVisible();
    await check(page.getByRole("row").filter({hasText:"7 days"})).toContainText("0 / 1");
    await check(page.getByRole("row").filter({hasText:"15 days"})).toContainText("1 / 1");
    await check(page.getByText("100.0%",{exact:true}).first()).toBeVisible();
    await check(page.getByText("SYN-EFF-CB",{exact:true})).toBeVisible();
    await page.screenshot({path:test.info().outputPath("effectiveness-desktop.png"),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await check(page.getByRole("heading",{name:"Repair effectiveness",exact:true})).toBeVisible();
    await page.screenshot({path:test.info().outputPath("effectiveness-mobile.png"),fullPage:true});
    await page.setViewportSize({width:1366,height:900});
    await page.getByRole("link",{name:"Comeback register"}).click();
    await page.getByPlaceholder("Exact RO number").fill("SYN-EFFECTIVENESS-RO");
    await page.getByRole("button",{name:"Find",exact:true}).click();
    await check(page).toHaveURL(/repairOrderId=syn-effectiveness-ro/);
    await check(page.getByLabel("Original repair job")).toHaveValue("syn-eff-job");
    await check(page.getByText("Synthetic historic return",{exact:false}).first()).toBeVisible();
    const initial=await ctx.request.get("/api/comebacks?repairOrderId=syn-effectiveness-ro");
    check(initial.status()).toBe(200);
    const existing=(await initial.json()).comebacks.find((c:{reportedConcern:string})=>c.reportedConcern==="Synthetic browser return");
    if(!existing){
      await check(page.getByLabel("Reported concern")).toBeEnabled();
      await page.getByLabel("Reported concern").fill("Synthetic browser return");
      const mutation=page.waitForResponse(r=>r.url().endsWith("/api/repair-jobs/syn-eff-job/comeback")&&r.request().method()==="POST");
      await check(page.getByRole("button",{name:"Open governed case"})).toBeEnabled();
      await page.getByRole("button",{name:"Open governed case"}).click();
      const response=await mutation;
      check(response.status(),await response.text()).toBe(201);
      await check(page.getByText("Comeback case opened.",{exact:true})).toBeVisible();
    }
    const refreshed=await ctx.request.get("/api/comebacks?repairOrderId=syn-effectiveness-ro");
    const record=(await refreshed.json()).comebacks.find((c:{reportedConcern:string})=>c.reportedConcern==="Synthetic browser return");
    check(record).toBeTruthy();
    await page.reload();
    await check(page.getByText("Synthetic browser return",{exact:false}).first()).toBeVisible();
    if(record.status==="OPEN"){
      await page.getByRole("combobox",{name:"Comeback case",exact:true}).selectOption(record.id);
      const response=page.waitForResponse(r=>r.url().endsWith(`/api/comebacks/${record.id}/transition`)&&r.request().method()==="POST");
      await page.getByRole("button",{name:"Record review transition"}).click();
      const transitionResponse=await response;
      check(transitionResponse.status(),await transitionResponse.text()).toBe(200);
    }
    await ctx.clearCookies();await ctx.addCookies([{name:"dispatch-board-session",value:fixture.collectorToken,url:origin}]);
    await page.goto("/diagnostics/repair-effectiveness");
    await check(page.getByText("Management access required for this report.")).toBeVisible();
    check((await ctx.request.get("/api/comebacks?repairOrderId=syn-effectiveness-ro")).status()).toBe(403);
  }finally{await ctx.close()}
});
