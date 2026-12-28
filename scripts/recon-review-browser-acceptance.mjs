// Read-only authenticated synthetic-review smoke/load probe. No production URLs or writes.
// Set RECON_REVIEW_BASE_URL=http://127.0.0.1:3000 and use the isolated synthetic-review server.
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { performance } from "node:perf_hooks";

const base = new URL(process.env.RECON_REVIEW_BASE_URL ?? "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost"].includes(base.hostname) || base.protocol !== "http:") throw Error("Synthetic local review only.");
const email = process.env.RECON_REVIEW_EMAIL ?? "morgan.manager@local.test";
if (!email.endsWith("@local.test")) throw Error("Use synthetic review staff only.");
const routes = [
  {path:"/recon-board?view=list",heading:"TMS Shop & Recon"},
  {path:"/recon-board/customer-shop",heading:"Customer Shop"},
  {path:"/recon-board/authorizations",heading:"Authorizations"},
  {path:"/recon-board/vendors",heading:"Outside Vendors"},
  {path:"/recon-board/dispatch",heading:"Shop Dispatch"},
  {path:"/recon-board/performance?days=90&vehicleType=CUSTOMER_REPAIR",heading:"Recon performance"}
];
const browser = await chromium.launch({headless:true});
const issues=[];
async function session(){const c=await browser.newContext({viewport:{width:1440,height:900}});const p=await c.newPage();const response=await p.request.post(new URL("/api/auth/login",base).href,{data:{email,password:process.env.RECON_REVIEW_PASSWORD??"dispatch123!"}});if(!response.ok())throw Error("Synthetic login failed");return {c,p};}
async function open(p,r){const start=performance.now();const response=await p.goto(new URL(r.path,base).href,{waitUntil:"domcontentloaded",timeout:90000});if(!response?.ok())throw Error(`${r.path} HTTP ${response?.status()}`);await p.getByRole("heading",{name:r.heading,exact:true}).first().waitFor({timeout:30000});await p.waitForFunction(()=>!document.body.innerText.includes("Preparing console"));return Math.round(performance.now()-start);}
const record=(name,ok,detail)=>{console.log(JSON.stringify({name,ok,detail}));if(!ok)issues.push(name);};
try{
 const {c,p}=await session();
 const timings=[];
 for(const r of routes){const first=await open(p,r);const warm=[];for(let i=0;i<3;i++)warm.push(await open(p,r));timings.push({route:r.path,firstMs:first,warmMs:warm,medianMs:[...warm].sort((a,b)=>a-b)[1],maxMs:Math.max(...warm)});}
 console.log(JSON.stringify({timings,units:"milliseconds to expected heading and ready text; dev server; first navigation not guaranteed cold"}));
 await open(p,routes[0]);
 const count=await p.locator("body").innerText().then(t=>t.match(/\d[\d,]* repair orders[^\n]*/i)?.[0]??"Not available in visible text");console.log(JSON.stringify({workload:count}));
 // Real keyboard interactions rather than only a static semantic scan.
 const columns=p.getByRole("button",{name:"Columns",exact:true});await columns.focus();await p.keyboard.press("Enter");record("columns keyboard open",await p.locator("#recon-column-menu").evaluate(el=>el.matches(":popover-open")));await p.keyboard.press("Escape");record("columns keyboard close",!await p.locator("#recon-column-menu").evaluate(el=>el.matches(":popover-open")));
 for(const [width,height] of [[720,900],[390,844]]){await p.setViewportSize({width,height});const w=await p.evaluate(()=>({viewport:innerWidth,doc:document.documentElement.scrollWidth}));record(`${width}px layout reflow`,w.doc<=w.viewport,w);await p.keyboard.press("Tab");record(`${width}px keyboard focus`,await p.evaluate(()=>Boolean(document.activeElement&&document.activeElement!==document.body)),await p.evaluate(()=>document.activeElement?.tagName));}
 await p.setViewportSize({width:1440,height:900});
 const dark=p.getByRole("button",{name:"Use dark appearance",exact:true});if(await dark.count()&&await p.evaluate(()=>document.documentElement.dataset.appTheme!=="dark")){await dark.click();await p.waitForFunction(()=>document.documentElement.dataset.appTheme==="dark");}
 for(const r of [routes[0],routes[3],routes[5]]){await open(p,r);await p.setViewportSize({width:390,height:844});const result=await new AxeBuilder({page:p}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();record(`dark mobile axe ${r.path}`,result.violations.length===0,result.violations.map(v=>({id:v.id,nodes:v.nodes.length})));await p.setViewportSize({width:1440,height:900});}
 await c.close();
 // Eight concurrent read-only browser sessions. Not a capacity/SLA or production-load test.
 const clients=await Promise.all(Array.from({length:8},()=>session()));try{const read=await Promise.all(clients.map(({p})=>open(p,routes[0])));console.log(JSON.stringify({concurrentReadTimingsMs:read,clients:8,maxMs:Math.max(...read)}));}finally{await Promise.all(clients.map(({c})=>c.close()));}
}finally{await browser.close();}
if(issues.length){console.error(JSON.stringify({issues}));process.exitCode=1;}
