import { describe, expect, it } from "vitest";
import { deriveInventoryProfitObservation, evaluateInventoryCostEvidence, canReadAcquisitionProfitSource } from "@/server/vehicle-identification/acquisition-profit-source";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
const date=(value:number)=>new Date(Date.UTC(2026,10,value,12));
const now=date(30);
const cost=(category:string,amountCents:number,reference=category)=>({category,amountCents,reference,status:"INCURRED",currency:"USD",source:"MANUAL_STAFF_REPORT",createdByUserId:"owner",observedAt:date(1),incurredAt:date(1),recoveredAt:null});
const event=(commandType:string,toStage:string,toState:string,version:number,at:Date,snapshot:unknown)=>({commandType,toStage,toState,version,occurredAt:at,snapshot});
function fixture(){
  const sale={approved:true,exactPriceCents:1000000,dealReference:"deal",approvedAt:date(25).toISOString()};
  const delivery={occurredAt:date(26).toISOString()};
  const match={acknowledged:true,status:"MATCHED",expectedDealReference:"deal",returnedDealReference:"deal",externalSystemCode:"DMS",externalReference:"ack",deliveryOccurredAt:delivery.occurredAt,reconciledAt:date(27).toISOString()};
  const authorized={authorizedAt:date(6).toISOString()};
  const ready={observedAt:date(7).toISOString(),physicalAvailable:true,internalAvailable:true,digitalAvailable:true};
  return {id:"unit",vehicleId:"vehicle",inventoryNumber:"SYN-1",locationId:"loc",ownerUserId:"owner",financialAcquiredAt:date(1),closedAt:date(27),lifecycleStage:"DELIVERED",location:{timezone:"America/Chicago"},vehicle:{id:"vehicle",year:2020,make:"FORD",model:"FUSION",vin:"12345678901234567",vinState:"VALID",status:"SOLD",duplicateKey:null,mergedIntoVehicleId:null,specificationSnapshot:null},costEntries:[cost("ACQUISITION",800000),cost("RECONDITIONING",40000)],frontlineWorkflow:{organizationId:"org",locationId:"loc",stage:"POST_RELEASE_VERIFICATION",operatingState:"COMPLETED",events:[event("AUTHORIZE_RELEASE","FRONTLINE_READY","ACTIVE",1,date(6),authorized),event("POST_RELEASE_VERIFY","POST_RELEASE_VERIFICATION","COMPLETED",2,date(7),ready)]},retailCompletion:{organizationId:"org",locationId:"loc",stage:"DELIVERED_RECONCILED",operatingState:"COMPLETED",saleAuthorizationSnapshot:sale,deliverySnapshot:delivery,reconciliationSnapshot:match,events:[event("AUTHORIZE_SALE","DELIVERY_READINESS","ACTIVE",1,date(25),sale),event("COMPLETE_DELIVERY","RECONCILIATION_HOLD","WAITING",2,date(26),delivery),event("RECORD_RECONCILIATION","DELIVERED_RECONCILED","COMPLETED",3,date(27),match)]}};
}
describe("inventory acquisition and profitability evidence",()=>{
  it("requires exact incurred documentation and preserves missing recon as unknown",()=>{
    expect(evaluateInventoryCostEvidence([cost("ACQUISITION",800000)],now)).toMatchObject({acquisitionCostCents:800000,reconCostCents:null,recordedDirectCostCents:null,financialStatus:"RECORDED_INCURRED"});
    expect(evaluateInventoryCostEvidence([],now)).toMatchObject({acquisitionCostCents:null,financialStatus:"MISSING_ACQUISITION"});
    expect(evaluateInventoryCostEvidence([{...cost("ACQUISITION",800000),status:"ESTIMATED"}],now).acquisitionCostCents).toBeNull();
    expect(evaluateInventoryCostEvidence([{...cost("ACQUISITION",800000),currency:"EUR"}],now).acquisitionCostCents).toBeNull();
    expect(evaluateInventoryCostEvidence([{...cost("ACQUISITION",800000),source:"UNKNOWN"}],now).acquisitionCostCents).toBeNull();
    expect(evaluateInventoryCostEvidence([{...cost("ACQUISITION",800000),reference:null}],now).acquisitionCostCents).toBeNull();
  });
  it("blocks duplicate or unreconciled active price candidates but ignores voided versions",()=>{
    expect(evaluateInventoryCostEvidence([cost("ACQUISITION",800000),cost("ACQUISITION",900000,"different")],now).acquisitionCostCents).toBeNull();
    expect(evaluateInventoryCostEvidence([cost("ACQUISITION",800000),cost("RECONDITIONING",40000,"acquisition")],now).acquisitionCostCents).toBeNull();
    expect(evaluateInventoryCostEvidence([cost("ACQUISITION",800000),{...cost("ACQUISITION",900000),status:"VOID"}],now).acquisitionCostCents).toBe(800000);
  });
  it("derives first verified readiness, approved matched-sale price and documented cost margin",()=>{
    const row=deriveInventoryProfitObservation(fixture(),"org",now);
    expect(row).toMatchObject({daysToFrontline:6,daysToSale:24,reconciledSaleCents:1000000,acquisitionCostCents:800000,reconCostCents:40000,recordedDirectCostCents:840000,recordedGrossCents:160000,saleStatus:"MATCHED_APPROVED_SALE",frontlineStatus:"VERIFIED_FRONTLINE"});
  });
  it("ignores failed post-release observations, stale authorization, foreign locations and absent dates",()=>{
    const source=fixture();
    source.frontlineWorkflow.events[1].snapshot={observedAt:date(7).toISOString(),physicalAvailable:true,internalAvailable:false,digitalAvailable:true};
    expect(deriveInventoryProfitObservation(source,"org",now).frontlineAt).toBeNull();
    source.frontlineWorkflow.events[1].snapshot={observedAt:date(7).toISOString(),physicalAvailable:true,internalAvailable:true,digitalAvailable:true};
    source.frontlineWorkflow.locationId="other";
    expect(deriveInventoryProfitObservation(source,"org",now).frontlineAt).toBeNull();
  });
  it("does not use an authorized or partially delivered deal as sales evidence",()=>{
    const source=fixture();
    source.retailCompletion.stage="RECONCILIATION_HOLD";
    expect(deriveInventoryProfitObservation(source,"org",now).reconciledSaleCents).toBeNull();
    source.retailCompletion.stage="DELIVERED_RECONCILED";
    source.retailCompletion.events.push(event("REQUEST_UNWIND","UNWIND_REVIEW","WAITING",4,date(28),{}));
    expect(deriveInventoryProfitObservation(source,"org",now).reconciledSaleCents).toBeNull();
  });
  it("rejects deal reference mismatch, inconsistent approved amount and timeline reversal",()=>{
    const source=fixture();
    source.retailCompletion.reconciliationSnapshot={...source.retailCompletion.reconciliationSnapshot,returnedDealReference:"other"};
    expect(deriveInventoryProfitObservation(source,"org",now).reconciledSaleCents).toBeNull();
    const another=fixture();
    another.retailCompletion.events[0].snapshot={...another.retailCompletion.saleAuthorizationSnapshot,exactPriceCents:900000};
    expect(deriveInventoryProfitObservation(another,"org",now).reconciledSaleCents).toBeNull();
    const badTimeline=fixture();badTimeline.retailCompletion.events[1].occurredAt=date(24);
    expect(deriveInventoryProfitObservation(badTimeline,"org",now).reconciledSaleCents).toBeNull();
  });
  it("applies location-scoped single-field financial and identity denies",()=>{
    const actor={id:"owner",roles:["General Manager"],isActive:true,duties:{all:[]}} as unknown as AuthenticatedUser;
    const denied={capability:"INVENTORY_COST_VIEW",effect:"DENY",locationId:"loc",constraints:{fieldAllowlist:["amountCents"]},validFrom:date(1),validTo:null} as VehicleCapabilityGrantRecord;
    expect(canReadAcquisitionProfitSource(actor,[],"loc",now,"owner")).toBe(true);
    expect(canReadAcquisitionProfitSource(actor,[denied],"loc",now,"owner")).toBe(false);
    expect(canReadAcquisitionProfitSource(actor,[denied],"other",now,"owner")).toBe(true);
    expect(canReadAcquisitionProfitSource({...actor,roles:["Mechanic"]},[],"loc",now,"owner")).toBe(false);
  });
});
