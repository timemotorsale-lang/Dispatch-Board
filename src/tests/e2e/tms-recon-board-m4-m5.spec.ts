import {test,expect} from "@playwright/test";
import {prisma} from "@/server/db/client";
import {prepareIsolatedRepairWorkday} from "./helpers/synthetic-workday";
test.skip(process.env.TMS_RECON_TEST_MODE!=="LIVE","Requires isolated Recon preview.");
test("Recon analytics, dispatcher and internal alert views render desktop and mobile",async({page})=>{
  const db=new URL(process.env.DATABASE_URL??"invalid:"),base=new URL(process.env.PLAYWRIGHT_BASE_URL??"invalid:");
  if(db.hostname!=="127.0.0.1"||base.hostname!=="127.0.0.1"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local preview required.");
  test.setTimeout(120000);
  const response=await page.request.post("/api/auth/login",{data:{email:"morgan.manager@local.test",password:"dispatch123!"}});
  expect(response.ok(),await response.text()).toBe(true);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  await page.setViewportSize({width:1440,height:900});
  await page.goto("/recon-board");
  await expect(page.getByRole("link",{name:"Performance",exact:true})).toBeVisible();
  await page.getByRole("link",{name:"Shop Dispatch",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Shop Dispatch",exact:true})).toBeVisible();
  await expect(page.getByRole("region",{name:"Shop job list"})).toBeVisible();
  await expect(page.getByRole("region",{name:"Staffing and dispatcher"})).not.toBeVisible();
  await page.getByText(/Staffing & dispatcher/).click();
  await expect(page.getByRole("region",{name:"Staffing and dispatcher"})).toBeVisible();
  await page.screenshot({path:test.info().outputPath("board-staffing.png"),fullPage:false});
  await page.getByRole("link",{name:"Performance",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Recon performance"})).toBeVisible({timeout:30000});
  await expect(page.getByRole("form",{name:"Report filters"})).toBeVisible();
  // Retained synthetic runs can deliberately exceed the report's all-location safety cap.
  // Verify the refusal is truthful and use a bounded, nonempty authorized site for the dashboard smoke check.
  if(await page.getByRole("alert").filter({hasText:"Report exceeds a safe record limit"}).isVisible()) {
    const scoped=await prisma.repairOrder.groupBy({by:["locationId"],where:{closedAt:null},_count:{_all:true}});
    const options=await page.getByRole("combobox",{name:"Location"}).locator("option").evaluateAll(items=>items.map(item=>(item as HTMLOptionElement).value));
    const candidate=scoped.find(row=>row.locationId&&options.includes(row.locationId)&&row._count._all>0&&row._count._all<100);
    expect(candidate,"A bounded authorized location with open orders is required").toBeTruthy();
    await page.getByRole("combobox",{name:"Location"}).selectOption(candidate!.locationId!);
    await page.getByRole("button",{name:"Apply",exact:true}).click();
  }
  await expect(page.getByRole("link",{name:/^On-time vs original promise:/})).toBeVisible();
  await page.screenshot({path:test.info().outputPath("performance-desktop.png"),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("heading",{name:"Recon performance"})).toBeVisible({timeout:30000});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
  await page.screenshot({path:test.info().outputPath("performance-mobile.png"),fullPage:true});
  await page.getByRole("link",{name:/^Open ROs now:/}).click();
  await expect(page.locator("#performance-drilldown")).toBeVisible({timeout:30000});
  await expect(page.locator("#performance-drilldown tbody tr").first()).toBeVisible();
  await page.getByRole("link",{name:"Back to TMS Recon"}).click();
  if(process.env.TMS_RECON_INTERNAL_ALERTS==="LIVE"){
    await page.getByTestId("recon-board").getByText("More",{exact:true}).click();
    await page.getByRole("link",{name:"Alerts",exact:true}).click({timeout:30000});
    await expect(page.getByRole("heading",{name:"Internal alerts"})).toBeVisible({timeout:30000});
    await page.getByRole("link",{name:"Include acknowledged"}).click();
    await expect(page.getByRole("link",{name:"Open only"})).toBeVisible();
    await page.screenshot({path:test.info().outputPath("alerts-mobile.png"),fullPage:true});
  }
});
