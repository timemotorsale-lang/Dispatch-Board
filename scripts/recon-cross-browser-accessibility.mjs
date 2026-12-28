// Isolated local browser acceptance. Real keyboard interactions and accessibility-tree checks;
// automated axe checks do not substitute for manual assistive-technology certification.
import { chromium, firefox, webkit } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = new URL(process.env.RECON_REVIEW_BASE_URL ?? "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost"].includes(base.hostname) || base.protocol !== "http:" || base.username || base.password) throw Error("Synthetic local review only.");
const email = process.env.RECON_REVIEW_EMAIL ?? "morgan.manager@local.test";
if (!email.endsWith("@local.test")) throw Error("Synthetic review staff only.");
const allRoutes = [
  ["/recon-board?view=list", "TMS Shop & Recon"],
  ["/recon-board/customer-shop", "Customer Shop"],
  ["/recon-board/authorizations", "Authorizations"],
  ["/recon-board/vendors", "Outside Vendors"],
  ["/recon-board/dispatch", "Shop Dispatch"],
  ["/recon-board/performance?days=90&vehicleType=CUSTOMER_REPAIR", "Recon performance"]
];
const routes=allRoutes.filter(([path])=>!process.env.RECON_ACCEPTANCE_ROUTE||process.env.RECON_ACCEPTANCE_ROUTE.split(",").some(part=>path.includes(part)));
if(!routes.length)throw Error("No matching routes");
const engines = { chromium, firefox, webkit, msedge:chromium, chrome:chromium };
const selected = (process.env.RECON_ACCEPTANCE_ENGINES ?? "chromium,firefox,webkit").split(",");
let failed = 0;
function record(engine, check, ok, detail) { if (!ok) failed++; console.log(JSON.stringify({engine,check,ok,detail})); }
for (const engine of (process.env.RECON_ACCEPTANCE_ZOOM_ONLY==="1"?[]:selected)) {
  let browser;
  try {
    if(!engines[engine])throw Error(`Unknown browser engine: ${engine}`);
    const channel=engine==="msedge"||engine==="chrome"?engine:undefined;
    browser = await engines[engine].launch({headless:true,...(channel?{channel}:{})});
    console.log(JSON.stringify({engine,version:browser.version()}));
    const context = await browser.newContext({viewport:{width:1440,height:900}});
    await context.route("**/*", route => new URL(route.request().url()).origin === base.origin || /^(data:|blob:)/.test(route.request().url()) ? route.continue() : route.abort());
    let page = await context.newPage();
    const login = await page.request.post(new URL("/api/auth/login",base).href,{data:{email,password:process.env.RECON_REVIEW_PASSWORD??"dispatch123!"},maxRedirects:0});
    if (!login.ok()) throw Error("Local synthetic authentication failed");
    const open = async (path,heading) => {
      const response=await page.goto(new URL(path,base).href,{waitUntil:"domcontentloaded",timeout:90000});
      if (!response?.ok()) throw Error(`${path}: HTTP ${response?.status()}`);
      await page.getByRole("heading",{name:heading,exact:true}).first().waitFor({timeout:30000});
      await page.waitForFunction(()=>!document.body.innerText.includes("Preparing console"));
    };
    for (const [path,heading] of routes) {
      try {
        await page.close(); page=await context.newPage();
        await open(path,heading);
        const ax = await page.getByRole("heading",{name:heading,exact:true}).first().ariaSnapshot();
        record(engine,`named heading ${path}`,ax.includes(heading),ax);
        for(const width of [1440,390,320]) {
          await page.setViewportSize({width,height:900});
          const geometry=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
          record(engine,`reflow ${width} ${path}`,geometry.document<=geometry.viewport,geometry);
          if(width!==320){
            const result=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
            record(engine,`axe ${width} ${path}`,result.violations.length===0,result.violations.map(v=>({id:v.id,nodes:v.nodes.length,example:v.nodes[0]?.target}))); 
          }
        }
      } catch(error) { record(engine,`route ${path}`,false,String(error)); }
    }
    try {
      await page.close(); page=await context.newPage();
      await open(...allRoutes[0]);
      const columns=page.getByRole("button",{name:"Columns",exact:true});
      await columns.focus(); await page.keyboard.press("Enter");
      const menu=page.locator("#recon-column-menu");
      record(engine,"keyboard opens columns",await menu.evaluate(el=>el.matches(":popover-open")));
      const snapshot=await menu.ariaSnapshot();
      record(engine,"column preferences announced as checkboxes",snapshot.includes("checkbox"),snapshot.slice(0,1000));
      await page.keyboard.press("Tab");
      record(engine,"keyboard enters columns",await menu.evaluate(el=>el.contains(document.activeElement)),await page.evaluate(()=>document.activeElement?.outerHTML.slice(0,200)));
      await page.keyboard.press("Escape");
      record(engine,"keyboard dismisses columns",!await menu.evaluate(el=>el.matches(":popover-open")));
      record(engine,"focus restored to columns",await columns.evaluate(el=>el===document.activeElement));
      const shop=page.getByRole("link",{name:"Customer Shop",exact:true}).first();
      await shop.focus(); await page.keyboard.press("Enter");
      await page.getByRole("heading",{name:"Customer Shop",exact:true}).first().waitFor();
      record(engine,"keyboard navigates to customer shop",new URL(page.url()).pathname==="/recon-board/customer-shop");
    } catch(error) { record(engine,"keyboard interaction",false,String(error)); }
    await context.close();
  } catch(error) { record(engine,"launch and login",false,String(error)); }
  finally {await browser?.close();}
}
// Native Chromium browser zoom (not pinch zoom or a viewport-size approximation).
// The temporary test-only extension controls zoom solely within a fresh browser profile.
if (selected.includes("chromium")) {
  const root=await mkdtemp(join(tmpdir(),"recon-native-zoom-"));
  let context;
  try {
    const extension=join(root,"extension"); await mkdir(extension);
    await writeFile(join(extension,"manifest.json"),JSON.stringify({manifest_version:3,name:"Isolated review zoom",version:"1.0",permissions:["tabs"],background:{service_worker:"worker.js"}}));
    await writeFile(join(extension,"worker.js"),"chrome.runtime.onInstalled.addListener(() => {});");
    context=await chromium.launchPersistentContext(join(root,"profile"),{channel:"chromium",headless:true,viewport:null,args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`,"--window-size=1440,900"]});
    await context.route("**/*",route=>new URL(route.request().url()).origin===base.origin||/^(data:|blob:)/.test(route.request().url())?route.continue():route.abort());
    const worker=context.serviceWorkers()[0]??await context.waitForEvent("serviceworker",{timeout:30000});
    const page=context.pages()[0];
    const login=await page.request.post(new URL("/api/auth/login",base).href,{data:{email,password:process.env.RECON_REVIEW_PASSWORD??"dispatch123!"},maxRedirects:0});
    if(!login.ok())throw Error("Synthetic authentication failed");
    async function zoom(factor) { return worker.evaluate(async factor=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});await chrome.tabs.setZoom(tab.id,factor);return chrome.tabs.getZoom(tab.id);},factor); }
    for(const [path,heading] of routes) {
      await page.goto(new URL(path,base).href,{waitUntil:"domcontentloaded",timeout:90000});
      await page.getByRole("heading",{name:heading,exact:true}).first().waitFor();
      await zoom(1); const original=await page.evaluate(()=>innerWidth);
      for(const factor of [2,4]){
        const actual=await zoom(factor);
        await page.waitForFunction(({original,factor})=>innerWidth<=Math.ceil(original/factor)+2,{original,factor});
        const geometry=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
        record("chromium",`native ${factor*100}% zoom ${path}`,Math.abs(actual-factor)<0.00001&&geometry.document<=geometry.viewport,{factor:actual,original,...geometry});
      }
    }
  } catch(error) { record("chromium","native browser zoom",false,String(error)); }
  finally { await context?.close(); await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100}); }
}
if(failed) process.exitCode=1;
