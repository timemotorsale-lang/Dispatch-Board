import { describe, expect, it } from "vitest";
import {checkRevision,validateProductCommand} from "@/server/retail-dms/products-domain";
const id="9a9b087f-f1ab-4daa-9737-7712e28ca110";
const product={id,revision:0,code:"gap-1",name:"Gap",category:"Protection",providerId:null,pricingMethod:"FIXED",priceCents:100,costCents:0,
  pathways:["bhph"],fitment:"",taxBasis:"",installationRequired:false,terms:"",status:"DRAFT"};
const create=(overrides:Record<string,unknown>={})=>validateProductCommand({action:"saveProduct",record:{...product,...overrides}});
describe("retail product administration",()=>{
  it("allows an unconfigured draft with a stable normalized code",()=>{
    expect(create().record).toMatchObject({id,revision:0,code:"GAP-1",status:"DRAFT"});
  });
  it("rejects unsupported paths, bad cents, mixed quote/price, and missing approval basis",()=>{
    for (const change of [{status:"ACTIVE"},{pathways:["retail-sale"]},{priceCents:-1},{costCents:1.5},{pricingMethod:"QUOTE"}])
      expect(()=>create(change)).toThrow();
    expect(create({status:"ACTIVE",taxBasis:"Approved tax review",terms:"Approved source terms"}).record).toMatchObject({status:"ACTIVE"});
  });
  it("requires an approved provider reference and real follow-up evidence",()=>{
    expect(()=>validateProductCommand({action:"saveProvider",record:{id,revision:0,name:"Provider",category:"Warranty",contact:"",reference:"",status:"ACTIVE"}})).toThrow();
    const c={id,revision:0,dealId:"deal-1",kind:"CANCELLATION",name:"Cancellation request",reference:"request-1",notes:"Await provider review",status:"FOLLOW_UP"};
    expect(()=>validateProductCommand({action:"saveCase",record:{...c,dealId:""}})).toThrow();
    expect(()=>validateProductCommand({action:"saveCase",record:{...c,status:"RESOLVED"}})).toThrow();
    expect(validateProductCommand({action:"saveCase",record:c}).record).toMatchObject({kind:"CANCELLATION",status:"FOLLOW_UP"});
  });
  it("rejects stale or mutated identity; recognizes exact retry without adding a second revision",()=>{
    const requested={...product,code:"GAP-1"};
    expect(checkRevision(null,requested,["code"])).toBe("create");
    expect(checkRevision({...requested,revision:1},requested,["code"])).toBe("replay");
    expect(checkRevision({...requested,revision:1},{...requested,revision:1},["code"])).toBe("update");
    expect(()=>checkRevision({...requested,revision:2},requested,["code"])).toThrow();
    expect(()=>checkRevision({...requested,revision:1},{...requested,revision:1,code:"NEW"},["code"])).toThrow();
  });
});
