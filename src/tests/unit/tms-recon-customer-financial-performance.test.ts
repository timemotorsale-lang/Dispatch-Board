import { describe, expect, it } from "vitest";
import { projectCustomerFinancialMetrics, type CustomerFinancialEvidence } from "@/server/tms-recon/customer-financial-performance";
import type { PerformanceOrder } from "@/server/tms-recon/performance-domain";
const from = new Date("2026-12-01T00:00:00Z"), to = new Date("2027-01-01T00:00:00Z");
const base = {id:"a",reference:"RO-A",label:"2020 Honda Civic",locationId:"shop",location:"Shop",origin:"CUSTOMER_REPAIR",stage:"CLOSED",operatingState:"CLOSED",closedAt:new Date("2026-12-20T12:00:00Z"),approvalIdentityVerified:true} as PerformanceOrder;
const evidence = (id:string,net:number|null,totalCents:number|null):CustomerFinancialEvidence=>({id,net,actual:totalCents===null?{status:"PENDING",review:null}:{status:"VERIFIED",review:{totalCents,contribution:net===null?null:net-totalCents}}});
const scope=new Set(["shop"]);
describe("Customer Shop financial performance",()=>{
  it("reconciles one net invoice per RO, includes losses and explicit zero, excludes missing reviews from profit",()=>{
    const orders=[base,{...base,id:"b"},{...base,id:"c"},{...base,id:"d"},base];
    const results=projectCustomerFinancialMetrics(orders,[evidence("a",10000,12000),evidence("b",20000,10000),evidence("c",0,0),evidence("d",5000,null)],scope,from,to);
    const metric=(key:string)=>results.find(m=>m.key===key);
    expect(metric("customer-net-billed")).toMatchObject({value:35000,eligible:4,verified:4});
    expect(metric("customer-average-ro")).toMatchObject({value:8750,eligible:4,verified:4});
    expect(metric("customer-reviewed-direct-cost")).toMatchObject({value:22000,eligible:4,verified:3});
    expect(metric("customer-gross-profit")).toMatchObject({value:8000,eligible:4,verified:3});
    expect(metric("customer-gross-profit")?.details[0].value).toBe(-2000);
  });
  it("excludes unauthorized, reopened, inventory, mismatched or prior-period orders",()=>{
    const orders=[base,{...base,id:"b",locationId:"other"},{...base,id:"c",stage:"HANDOFF"},{...base,id:"d",origin:"INVENTORY_RECON"},{...base,id:"e",approvalIdentityVerified:false},{...base,id:"f",closedAt:new Date("2026-11-30")}];
    const results=projectCustomerFinancialMetrics(orders,[],scope,from,to);
    expect(results.every(m=>m.eligible===1&&m.verified===0&&m.value===null)).toBe(true);
  });
  it("retains a signed loss and reports unavailable when cost review is stale",()=>{
    const loss=projectCustomerFinancialMetrics([base],[evidence("a",100,300)],scope,from,to);
    expect(loss.find(m=>m.key==="customer-gross-profit")?.value).toBe(-200);
    const stale=projectCustomerFinancialMetrics([base],[{...evidence("a",100,300),actual:{status:"STALE",review:null}}],scope,from,to);
    expect(stale.find(m=>m.key==="customer-gross-profit")?.value).toBeNull();
    expect(projectCustomerFinancialMetrics([base],null,scope,from,to).every(m=>m.value===null)).toBe(true);
  });
  it("fails closed for conflicting duplicate rows and inconsistent contribution",()=>{
    expect(projectCustomerFinancialMetrics([base],[evidence("a",100,50),evidence("a",200,50)],scope,from,to).every(m=>m.value===null)).toBe(true);
    const conflict={id:"a",net:100,actual:{status:"VERIFIED",review:{totalCents:50,contribution:500}}};
    expect(projectCustomerFinancialMetrics([base],[conflict],scope,from,to).find(m=>m.key==="customer-gross-profit")?.value).toBeNull();
  });
});
