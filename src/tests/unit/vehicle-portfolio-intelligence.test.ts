import { describe, expect, it, vi } from "vitest";
import { assessPortfolioSubject, summarizePortfolio, type PortfolioIndex, type PortfolioSubject } from "@/server/vehicle-identification/portfolio-intelligence-domain";
import { canReadPortfolio, portfolioFilters } from "@/server/vehicle-identification/portfolio-intelligence";
import type { VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";

const now = new Date("2026-12-23T15:00:00Z"), vin = "1HGCM82633A004352";
const current = (status="NOT_OPEN_REPORTED", snapshot:unknown={vin}, source="OEM_DEALER") => ({status,snapshot,source,createdAt:new Date("2026-12-22T15:00:00Z")});
const subject = (): PortfolioSubject => ({id:"c1",reference:"SYNTHETIC",workflowStatus:"WATCH",locationId:"location",locationName:"Test",vehicle:{
  id:"v1",vehicleNumber:"VEH-TEST",status:"ACTIVE",year:2018,make:"Honda",model:"Civic",vin,vinState:"VALID",duplicateKey:null,mergedIntoVehicleId:null,
  specificationSnapshot:null,intelligenceReviews:[current()]}});
const available: PortfolioIndex = {stale:false,match:identity=>({communications:identity.model==="CIVIC" || identity.model==="CLARITY PLUG-IN HYBRID",investigations:false})};

describe("portfolio intelligence evidence review",()=>{
  it("distinguishes catalog membership from a recorded VIN outcome and avoids exposing raw VIN data",()=>{
    const result=assessPortfolioSubject(subject(),available,now);
    expect(result).toMatchObject({coverage:"INDEX_MATCHED",recall:"NOT_OPEN_REPORTED",needsAttention:false,matches:{communications:true,investigations:false}});
    expect(JSON.stringify(result)).not.toContain(vin);
    const unknown=subject();unknown.vehicle.model="Fit";
    expect(assessPortfolioSubject(unknown,available,now)).toMatchObject({coverage:"NO_INDEX_MATCH",recall:"NOT_OPEN_REPORTED"});
  });
  it("does not use ambiguous or invalid identity to broaden model matching",()=>{
    const s=subject();s.vehicle.model="Clarity";const match=vi.fn(available.match);
    expect(assessPortfolioSubject(s,{...available,match},now).coverage).toBe("CONFIGURATION_REQUIRED");expect(match).not.toHaveBeenCalled();
    s.vehicle.duplicateKey="duplicate";
    expect(assessPortfolioSubject(s,{...available,match},now)).toMatchObject({coverage:"IDENTITY_REQUIRED",recall:"IDENTITY_CHANGED"});expect(match).not.toHaveBeenCalled();
    s.vehicle.duplicateKey=null;
    s.vehicle.specificationSnapshot={vin,specifications:{modelYear:2018,make:"Honda",model:"Clarity",electrificationLevel:"PHEV (Plug-in Hybrid Electric Vehicle)",fuelTypePrimary:"Electric",fuelTypeSecondary:"Gasoline"},fieldOrigins:{electrificationLevel:{authority:"MANUFACTURER_SUBMITTED_VIN_DATA",source:"NHTSA_VPIC",sourceReference:vin}}};
    expect(assessPortfolioSubject(s,{...available,match},now)).toMatchObject({coverage:"INDEX_MATCHED",sourceModel:"CLARITY PLUG-IN HYBRID"});
    expect(match).toHaveBeenCalledWith({year:2018,make:"Honda",model:"CLARITY PLUG-IN HYBRID"});
  });
  it("distinguishes unavailable and stale data without dropping partial positive evidence",()=>{
    expect(assessPortfolioSubject(subject(),{stale:false,match:()=>({communications:true,investigations:null})},now)).toMatchObject({coverage:"SOURCE_UNAVAILABLE",matches:{communications:true,investigations:null},needsAttention:true});
    expect(assessPortfolioSubject(subject(),{...available,stale:true},now).needsAttention).toBe(true);
  });
  it("requires review for missing, outdated identity, undetermined and future recall records",()=>{
    const s=subject();
    for(const [records,outcome] of [[[],"NO_CHECK"],[[current("OPEN_REPORTED")],"OPEN_REPORTED"],[[current("NOT_OPEN_REPORTED",{vin:"other"})],"IDENTITY_CHANGED"],[[current("NOT_OPEN_REPORTED",{vin},"NOT_AUTHORIZED")],"UNDETERMINED"],[[current("UNDETERMINED")],"UNDETERMINED"],[[{...current(),createdAt:new Date("2027-01-01")}],"NO_CHECK"]] as const){
      s.vehicle.intelligenceReviews=[...records];expect(assessPortfolioSubject(s,available,now)).toMatchObject({recall:outcome,needsAttention:true});
    }
  });
  it("counts cases or units, not unique vehicles; coverage and recall totals reconcile",()=>{
    const one=subject(),two=subject();two.id="c2";two.vehicle.intelligenceReviews=[];
    expect(summarizePortfolio([one,two],available,now)).toMatchObject({total:2,attention:1,coverage:{INDEX_MATCHED:2},recall:{NOT_OPEN_REPORTED:1,NO_CHECK:1}});
  });
});

describe("portfolio permissions and selection",()=>{
  const gm={id:"gm",name:"GM",email:"gm@example.invalid",isActive:true,roles:["General Manager"],duties:{all:[],direct:[],roleDefaults:[]}};
  const grant=(overrides:Partial<VehicleCapabilityGrantRecord>={}):VehicleCapabilityGrantRecord=>({capability:"INVENTORY_UNIT_VIEW",effect:"DENY",locationId:"location",validFrom:new Date("2026-12-20"),validTo:null,...overrides});
  it("requires active GM and honors explicit denial and field-scoped grants",()=>{
    expect(canReadPortfolio(gm,[],"location",now)).toBe(true);
    expect(canReadPortfolio({...gm,roles:["Collector"]},[],"location",now)).toBe(false);
    expect(canReadPortfolio({...gm,isActive:false},[],"location",now)).toBe(false);
    expect(canReadPortfolio(gm,[grant()],"location",now)).toBe(false);
    expect(canReadPortfolio(gm,[grant()],"other",now)).toBe(true);
    expect(canReadPortfolio(gm,[grant({capability:"VEHICLE_OPERATIONS_VIEW",locationId:null})],null,now)).toBe(false);
    expect(canReadPortfolio(gm,[grant({effect:"ALLOW",constraints:{fieldAllowlist:["id"]}})],"location",now)).toBe(false);
    expect(canReadPortfolio(gm,[grant({effect:"DENY",constraints:{ownResourcesOnly:true}})],"location",now,"gm")).toBe(false);
  });
  it("validates malformed query parameters and bounds search text",()=>{
    expect(portfolioFilters({scope:["inventory"],location:["unknown"],q:"a".repeat(120),view:"invalid",page:"-1"})).toMatchObject({scope:"acquisition",location:"all",q:"a".repeat(100),view:"all",page:1});
    expect(portfolioFilters({scope:"inventory",page:"12",view:"attention"})).toMatchObject({scope:"inventory",view:"attention",page:12});
  });
});
