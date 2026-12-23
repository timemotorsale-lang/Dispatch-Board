import { readFileSync } from "node:fs";
import { expect,test } from "@playwright/test";

test.skip(process.env.RUN_COLLECTIONS_BROWSER !== "1","Requires isolated synthetic Collections fixture.");
if (process.env.RUN_COLLECTIONS_BROWSER==="1") {
  const url=new URL(process.env.PLAYWRIGHT_BASE_URL??"http://invalid");
  if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||url.port!==process.env.COLLECTIONS_TEST_PORT||!url.port||url.port==="3000"||url.username||url.password||url.pathname!=="/"||url.search||url.hash||process.env.PLAYWRIGHT_SKIP_WEB_SERVER!=="1")throw Error("Use isolated loopback fixture.");
}
test("manager navigates account and portfolio performance at operational screen widths",async({browser,baseURL})=>{
  test.setTimeout(240000);
  const f=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8")) as {accountId:string;adminToken:string;nativeAccountId?:string};
  const ctx=await browser.newContext({serviceWorkers:"block",acceptDownloads:true});
  const origin=new URL(baseURL!).origin;
  await ctx.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());

  await ctx.addCookies([{name:"dispatch-board-session",value:f.adminToken,url:baseURL!}]);
  // Prepare the synthetic operator through the ordinary reminder workflow so
  // the unrelated timed toast cannot race the collections navigation.
  const rhythm=await ctx.request.get(origin+"/api/coo-workbook/rhythm");
  if(rhythm.ok()){
    const model=await rhythm.json();
    if(model.operatingRhythm?.startTheDay?.complete===false){
      const reason=await ctx.request.post(origin+"/api/coo-workbook/rhythm",{data:{action:"START_DELAY_EXPLAINED",reason:"Synthetic Collections performance verification; not starting an operational workday.",sourcePath:"/collections/dashboard",workbookId:model.workbookId}});
      expect(reason.status()).toBe(201);
    }
  }
  const page=await ctx.newPage();
  page.setDefaultTimeout(15000);
  await page.addLocatorHandler(page.getByRole("status",{name:"Operating rhythm reminder"}),async toast=>{
    const snooze=toast.getByRole("button",{name:"Remind me in 15"});
    if(await snooze.isVisible())await snooze.click();
    else await toast.getByRole("button",{name:"Dismiss reminder"}).click();
  });
  await page.addLocatorHandler(page.getByRole("dialog",{name:"Operating rhythm reminder"}),async dialog=>{
    await dialog.getByRole("textbox").fill("Synthetic Collections performance verification; not starting an operational workday.");
    await dialog.getByRole("button",{name:"Save reason",exact:true}).click();
  });
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
  try {
    await page.goto("/collections/accounts/"+f.accountId,{waitUntil:"domcontentloaded",timeout:90000});
    const performanceTab=page.getByRole("tab",{name:"Performance",exact:true});
    await expect(async()=>{await performanceTab.click({timeout:5000});await expect(performanceTab).toHaveAttribute("aria-selected","true",{timeout:2000});}).toPass({timeout:30000});
    await expect(page.getByText("Payment timing not verified.")).toBeVisible({timeout:60000});
    await expect(page.getByRole("region",{name:"Account summary"}).getByText("Last payment",{exact:true})).toBeVisible();
    await expect(page.getByText("Days since last payment:",{exact:true})).toBeVisible();
    await page.getByText("Other reporting dates",{exact:true}).click();
    await page.getByRole("combobox",{name:"Reporting period",exact:true}).selectOption("today");
    await page.getByRole("button",{name:"Apply",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Reported account position"})).toBeVisible();
    await page.getByRole("button",{name:"Recorded lifetime",exact:true}).click();
    await expect(page.getByText("Payment timing not verified.")).toBeVisible({timeout:60000});
    for (const width of [1366,1024,390]) {
      await page.setViewportSize({width,height:900});
      await expect(page.getByRole("heading",{name:"Account performance"})).toBeVisible();
      await page.screenshot({path:test.info().outputPath("account-"+width+".png"),timeout:15000});
    }
    if(f.nativeAccountId){
      await page.goto("/collections/accounts/"+f.nativeAccountId+"?view=performance",{waitUntil:"domcontentloaded",timeout:90000});
      await expect(page.getByRole("img",{name:/On-time rate distribution:/})).toBeVisible({timeout:60000});
      await expect(page.getByRole("heading",{name:"Payment behavior by due month"})).toBeVisible();
      const lastPayment=page.getByRole("button",{name:/Open last payment ledger entry/});
      await expect(lastPayment).toBeVisible();
      await lastPayment.click();
      await expect(page.locator('[id^="ledger-entry-"]:focus')).toContainText("$100.00");
      await performanceTab.click();
      await expect(page.getByRole("img",{name:/On-time rate distribution:/})).toBeVisible();
      const band=page.getByRole("button",{name:/^1-7 days/});
      await band.click();
      await expect(page.getByText("Filter: 1-7 days")).toBeVisible();
      const detail=page.getByText(/Installment details/);
      await detail.click();
      await page.getByRole("button",{name:/^8-15 days/}).click();
      await expect(page.getByText("Filter: 8-15 days")).toBeVisible();
      await expect(page.getByRole("columnheader",{name:"Completed"})).toBeVisible();
      for(const width of [1366,1024,390]){
        await page.setViewportSize({width,height:900});
        await expect(page.getByRole("img",{name:/On-time rate distribution:/})).toBeVisible();
        await page.getByRole("heading",{name:"Payment performance",exact:true}).scrollIntoViewIfNeeded();
        await page.screenshot({path:test.info().outputPath("verified-account-"+width+".png"),timeout:15000});
      }
      await page.getByRole("button",{name:"Recorded lifetime",exact:true}).click();
      await expect(page.getByRole("img",{name:/On-time rate distribution:/})).toBeVisible({timeout:60000});
    }
    await page.getByRole("link",{name:"Performance",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Collections performance"})).toBeVisible({timeout:60000});
    await page.getByRole("button",{name:"Cash",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Receipt performance"})).toBeVisible({timeout:60000});
    await page.getByRole("button",{name:"Calculate verified schedules"}).click();
    await expect(page.getByText("Verified accounts", {exact:true})).toBeVisible({timeout:60000});
    await page.getByRole("button",{name:"Staff",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Staff activity"})).toBeVisible();
    await page.getByRole("button",{name:"Reports",exact:true}).click();
    const download=page.waitForEvent("download");await page.getByRole("button",{name:"Portfolio CSV"}).click();expect((await download).suggestedFilename()).toBe("portfolio-performance.csv");
    await page.getByRole("button",{name:"Overview",exact:true}).click();
    await page.getByRole("button",{name:/91–120 days/}).click();
    await expect(page.getByText(/matching accounts · report/)).toBeVisible({timeout:60000});
    await page.getByRole("button",{name:"Close list"}).click();
    await page.getByRole("button",{name:"Portfolio",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Portfolio movement"})).toBeVisible();
    await expect(page.getByRole("heading",{name:"Origination cohorts"})).toBeVisible();
    await page.getByRole("button",{name:/^Current /}).click();
    const accountLink=page.locator('a[href*="reportReturn="]').first();
    await expect(accountLink).toBeVisible({timeout:60000});
    await accountLink.click();
    await expect(page.getByRole("link",{name:/Back to report/})).toBeVisible({timeout:60000});
    await page.getByRole("link",{name:/Back to report/}).click();
    await expect(page.getByText(/matching accounts · report/)).toBeVisible({timeout:60000});
    await page.getByRole("button",{name:"Close list"}).click();
    for (const width of [1366,1024,390]) {
      await page.setViewportSize({width,height:900});
      await expect(page.getByRole("heading",{name:"Imported portfolio position"})).toBeVisible();
      await expect(page.getByRole("img",{name:/Accounts distribution:/})).toBeVisible();
      await expect(page.getByRole("img",{name:/Balance distribution:/})).toBeVisible();
      const tile=page.getByRole("button",{name:/^Current /});
      expect(await tile.evaluate(el=>getComputedStyle(el).display)).toBe("grid");
      await page.getByRole("heading",{name:"Imported portfolio position"}).scrollIntoViewIfNeeded();
      await page.screenshot({path:test.info().outputPath("portfolio-"+width+".png"),timeout:15000});
    }
    expect(errors).toEqual([]);
  }finally{await ctx.close().catch(()=>{});}
});

test("latest receipt updates the account summary and links to the saved PDF",async({browser,baseURL})=>{
  test.setTimeout(120000);
  const f=JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH!,"utf8")) as {accountId:string;adminToken:string};
  const ctx=await browser.newContext({serviceWorkers:"block"});
  const origin=new URL(baseURL!).origin;
  await ctx.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await ctx.route("**/api/coo-workbook/rhythm*",route=>route.fulfill({status:503,json:{error:"Outside Collections test."}}));
  await ctx.addCookies([{name:"dispatch-board-session",value:f.adminToken,url:baseURL!}]);
  try {
    const page=await ctx.newPage(),path="/collections/accounts/"+f.accountId+"?view=promises&sheet=payment";
    await page.goto(path,{waitUntil:"domcontentloaded",timeout:90000});
    const form=page.getByRole("tabpanel",{name:"Record payment"});
    await expect(form.getByLabel("Amount ($)")).toBeEnabled({timeout:30000});
    await form.getByLabel("Amount ($)").fill("123.45");
    await form.getByLabel("Payment method").selectOption("CASH");
    await form.getByRole("button",{name:"Record received payment",exact:true}).click();
    const last=page.getByRole("region",{name:"Account summary"}).getByRole("link",{name:/Open last payment receipt.*\$123\.45/});
    await expect(last).toBeVisible({timeout:30000});
    const href=await last.getAttribute("href");
    const pdf=await ctx.request.get(origin+href);
    expect(pdf.ok()).toBe(true);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    await page.reload({waitUntil:"domcontentloaded"});
    await expect(last).toHaveAttribute("href",href!);
    for(const width of [1366,1024,390]){
      await page.setViewportSize({width,height:900});
      expect(await page.locator("[data-collections-page]").evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      await page.getByRole("region",{name:"Account summary"}).screenshot({path:test.info().outputPath("last-payment-"+width+".png")});
    }
  } finally {await ctx.close();}
});
