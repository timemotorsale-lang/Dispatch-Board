import { describe, expect, it } from "vitest";
import { buildRepairEffectiveness, type CompletedCandidate, type ComebackRecord } from "@/server/diagnostics/repair-effectiveness-domain";
const now = new Date("2026-12-23T12:00:00Z"), day = 86400000;
const ago = (days:number)=>new Date(now.getTime()-day*days);
function order(id:string,days:number):CompletedCandidate {
  const closedAt=ago(days), inspectedAt=ago(days+1);
  return {id,repairOrderNumber:id,vehicleId:id,origin:"CUSTOMER_REPAIR",closedAt,stage:"CLOSED",operatingState:"CLOSED",openedAt:ago(days+2),
    vehicle:{year:2018,make:"Honda",model:"Clarity",vinState:"VALID",duplicateKey:null,mergedIntoVehicleId:null},
    serviceVisit:{concernSummary:"Battery warning"},closureEvents:[{type:"CLOSED",resultingStage:"CLOSED",occurredAt:closedAt,invoicePackageId:"invoice",keysVerified:true,handoffEvidence:["customer delivery"]}],
    releaseAuthorization:{authorizedAt:inspectedAt,keysVerified:true,destination:"CUSTOMER_DELIVERY"},
    repairJobs:[{id:id+"-job",status:"QC_PASSED",workTypeCode:"ELECTRICAL",qualityInspections:[{version:1,disposition:"PASSED",safetyChecksPassed:true,peerVerificationRequired:false,peerVerificationPassed:false,roadTestRequired:false,roadTestOutcome:"NOT_REQUIRED",inspectedAt}]}]};
}
function cb(id:string,o:CompletedCandidate,after:number):ComebackRecord {
  return {id,caseNumber:id,originalRepairOrderId:o.id,originalRepairJobId:o.repairJobs[0].id,reportedAt:new Date(o.closedAt!.getTime()+after*day),status:"OPEN",responsibility:"UNDETERMINED",reasonCategory:"WORKMANSHIP_REVIEW",resolvedAt:null,followUpDueAt:ago(1)};
}
describe("repair effectiveness cohorts",()=>{
  it("uses mature denominators and deduplicates linked cases; 7 and 15-day boundaries inclusive",()=>{
    const old=order("old",100), medium=order("medium",40), young=order("young",6);
    const result=buildRepairEffectiveness({orders:[old,medium,young],comebacks:[cb("a",old,7),cb("b",old,15),cb("c",medium,15),cb("d",young,2)],visits:[],asOf:now,since:ago(365)});
    expect(result.windows.map(w=>[w.days,w.mature,w.reported,w.withoutReported])).toEqual([[7,2,1,1],[15,2,2,0],[30,2,2,0],[60,1,1,0],[90,1,1,0]]);
    expect(result.reportedCases).toBe(4);expect(result.reportedOrders).toBe(3);expect(result.pending).toBe(4);
  });
  it("does not count admin closes, unreleased or open jobs, reopened or stale QC",()=>{
    const valid=order("ok",100), administrative=order("admin",100), failed=order("failed",100), reopened=order("reopened",100), late=order("late",100);
    administrative.closureEvents=[];failed.repairJobs[0].qualityInspections[0].safetyChecksPassed=false;reopened.stage="HANDOFF";late.repairJobs[0].qualityInspections[0].inspectedAt=ago(99);
    const result=buildRepairEffectiveness({orders:[valid,administrative,failed,reopened,late],visits:[],comebacks:[cb("orphan",administrative,4)],asOf:now,since:ago(365)});
    expect(result.completed).toBe(1);expect(result.excluded).toBe(4);expect(result.excludedCases).toBe(1);
  });
  it("failed first QC remains a first-pass failure even after passing rework; missing version 1 is unmeasured",()=>{
    const a=order("a",100),b=order("b",100),c=order("c",100);
    const qc=a.repairJobs[0].qualityInspections[0]; a.repairJobs[0].qualityInspections=[{...qc,disposition:"FAILED"},{...qc,version:2}]; b.repairJobs[0].qualityInspections[0].version=2;
    expect(buildRepairEffectiveness({orders:[a,b,c],visits:[],comebacks:[],asOf:now,since:ago(365)}).qc).toEqual({total:3,measured:2,firstPass:1});
  });
  it("keeps exact concern repeats separate and excludes duplicate identity, overlaps and different symptoms",()=>{
    const a=order("a",100),b=order("b",100);b.vehicle.duplicateKey="duplicate";
    const visits=[{id:"different",vehicleId:a.id,origin:a.origin,openedAt:ago(94),serviceVisit:{concernSummary:"Engine noise"}},{id:"overlap",vehicleId:a.id,origin:a.origin,openedAt:ago(101),serviceVisit:{concernSummary:"Battery warning"}},{id:"repeat",vehicleId:a.id,origin:a.origin,openedAt:ago(85),serviceVisit:{concernSummary:" battery   WARNING "}}];
    const result=buildRepairEffectiveness({orders:[a,b],visits,comebacks:[],asOf:now,since:ago(365)});
    expect(result.windows[0]).toMatchObject({matchable:1,possibleRepeat:0,reported:0});expect(result.windows[1]).toMatchObject({matchable:1,possibleRepeat:1,reported:0});
  });
  it("rejects pre-close, future or mismatched jobs; only reviewed responsibility is counted",()=>{
    const a=order("a",100),valid=cb("valid",a,8);valid.status="RESOLVED";valid.resolvedAt=ago(80);valid.responsibility="DEALERSHIP";
    const pending=cb("pending",a,10);pending.responsibility="DEALERSHIP";
    const result=buildRepairEffectiveness({orders:[a],visits:[],comebacks:[valid,pending,cb("pre",a,-1),cb("future",a,101),{...cb("wrong",a,9),originalRepairJobId:"other"}],asOf:now,since:ago(365)});
    expect(result.reportedCases).toBe(2);expect(result.excludedCases).toBe(3);expect(result.dealershipResponsibility).toBe(1);expect(result.reviewResolved).toBe(1);
  });
  it("does not fabricate zero-denominator rates",()=>{const r=buildRepairEffectiveness({orders:[],visits:[],comebacks:[],asOf:now,since:ago(365)});expect(r.windows.every(w=>w.mature===0&&w.reported===0&&w.matchable===0)).toBe(true);});
});
