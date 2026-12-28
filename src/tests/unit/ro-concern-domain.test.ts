import { describe, expect, it } from "vitest";
import { currentConcernStatus, deferredItems, parseConcernSnapshot, validReviewDate, type ConcernRecord, type ScopeEvidence } from "@/server/tms-recon/ro-concern-domain";
const stamp = new Date("2026-10-10T15:00:00Z");
const order: ScopeEvidence={
  id:"ro",organizationId:"org",estimateVersions:[{id:"estimate",organizationId:"org",repairOrderId:"ro",version:1,status:"PRESENTED",lineItems:[{key:"a",type:"LABOR",description:"Brake service"},{key:"b",type:"LABOR",description:"Exhaust"},{key:"p",type:"PART",description:"Pad kit"}],authorizations:[]}],repairJobs:[]
};
const tracked={workState:"REPORTED" as const,estimateId:"estimate",lineKey:"a"};
function withDecision(disposition:string,authorizedLineKeys:unknown) {
  return {...order,estimateVersions:[{...order.estimateVersions[0],authorizations:[{id:"auth",organizationId:"org",repairOrderId:"ro",estimateVersionId:"estimate",disposition,authorizedLineKeys,createdAt:stamp,decidedAt:stamp}]}]};
}
function approvedJob(status:string,qcPassedAt:Date|null=null,qcFailedAt:Date|null=null){
  return {id:"job",organizationId:"org",repairOrderId:"ro",authorizationId:"auth",estimateVersionId:"estimate",authorizedLineKey:"a",status,qcPassedAt,qcFailedAt};
}
describe("individual concern evidence",()=>{
  it("requires linked lines; separate concerns preserve independent dispositions",()=>{
    const partial=withDecision("PARTIAL",["a"]);
    expect(currentConcernStatus(partial,{...tracked,estimateId:null,lineKey:null})).toBe("Reported");
    expect(currentConcernStatus(partial,tracked)).toBe("Approved · job not recorded");
    expect(currentConcernStatus(partial,{...tracked,lineKey:"b"})).toBe("Not approved in partial decision");
    const repaired={...partial,repairJobs:[approvedJob("QC_PASSED",new Date(+stamp+3600_000))]};
    expect(currentConcernStatus(repaired,tracked)).toBe("Resolved · QC passed");
    expect(currentConcernStatus(repaired,{...tracked,lineKey:"b"})).toBe("Not approved in partial decision");
  });
  it("does not infer resolution from false QC or wrong authorization",()=>{
    const partial=withDecision("PARTIAL",["a"]);
    expect(currentConcernStatus({...partial,repairJobs:[approvedJob("QC_PASSED")]},tracked)).not.toContain("Resolved");
    expect(currentConcernStatus({...partial,repairJobs:[approvedJob("QC_PASSED",stamp,new Date(+stamp+1))]},tracked)).not.toContain("Resolved");
    expect(currentConcernStatus({...partial,repairJobs:[{...approvedJob("QC_PASSED",stamp),authorizationId:"wrong"}]},tracked)).toBe("Approved · job not recorded");
    expect(currentConcernStatus({...partial,repairJobs:[{...approvedJob("QC_PASSED",stamp),organizationId:"other"}]},tracked)).toBe("Approved · job not recorded");
  });
  it("recognizes stale estimates and refuses malformed decisions",()=>{
    const partial=withDecision("PARTIAL",["a"]);
    expect(currentConcernStatus({...partial,estimateVersions:[{...partial.estimateVersions[0],id:"new",version:2},...partial.estimateVersions]},tracked)).toBe("Review superseded estimate link");
    expect(currentConcernStatus({...partial,estimateVersions:[{...partial.estimateVersions[0],id:"new",version:2},...partial.estimateVersions],repairJobs:[approvedJob("QC_PASSED",new Date(+stamp+1))]},tracked)).toBe("Resolved · QC passed (prior estimate)");
    expect(currentConcernStatus(withDecision("ACCEPTED",["a"]),tracked)).toBe("Decision evidence unclear");
    expect(currentConcernStatus(withDecision("PARTIAL",["wrong"]),tracked)).toBe("Decision evidence unclear");
    expect(currentConcernStatus(order,tracked)).toBe("Awaiting decision");
  });
});
describe("deferred recommendations",()=>{
  it("transfers only unapproved labor from an exact recorded decision, with provenance and no prices",()=>{
    const items=deferredItems(withDecision("PARTIAL",["a"]));
    expect(items).toEqual([{key:"b",type:"LABOR",description:"Exhaust",estimateId:"estimate",authorizationId:"auth",disposition:"Not approved"}]);
    expect(deferredItems(withDecision("DEFERRED",[])).map(x=>x.key)).toEqual(["a","b"]);
    expect(deferredItems(withDecision("DECLINED",[])).map(x=>x.key)).toEqual(["a","b"]);
    expect(deferredItems(withDecision("ACCEPTED",["a","b","p"]))).toEqual([]);
    expect(deferredItems(order)).toEqual([]);
  });
  it("excludes known historical jobs and foreign or ambiguous evidence",()=>{
    const declined=withDecision("DECLINED",[]);
    expect(deferredItems({...declined,repairJobs:[approvedJob("QC_PASSED",stamp)]}).map(x=>x.key)).toEqual(["b"]);
    const estimate=declined.estimateVersions[0];
    expect(deferredItems({...declined,estimateVersions:[{...estimate,authorizations:[{...estimate.authorizations[0],repairOrderId:"other"}]}]})).toEqual([]);
    expect(deferredItems({...declined,estimateVersions:[{...estimate,authorizations:[...estimate.authorizations,{...estimate.authorizations[0],id:"other"}]}]})).toEqual([]);
  });
});
describe("audited concern snapshots",()=>{
  const identity={orderId:"ro",visitId:"visit",vehicleId:"car",customerId:"customer"};
  const record: ConcernRecord={id:"id",description:"Noise",source:"REPORTED",reportedAt:stamp.toISOString(),reportedBy:"Advisor",ownerId:"advisor",ownerName:"Advisor",reviewDate:null,note:"",workState:"REPORTED",diagnosisId:null,estimateId:null,lineKey:null,prior:null};
  it("validates identity, source, duplicate and linkage",()=>{
    expect(parseConcernSnapshot({...identity,records:[record]},identity)).toEqual([record]);
    expect(()=>parseConcernSnapshot({...identity,customerId:"other",records:[record]},identity)).toThrow();
    expect(()=>parseConcernSnapshot({...identity,records:[record,record]},identity)).toThrow();
    expect(()=>parseConcernSnapshot({...identity,records:[{...record,source:"PRIOR_RECOMMENDATION"}]},identity)).toThrow();
    expect(()=>parseConcernSnapshot({...identity,records:[{...record,estimateId:"est"}]},identity)).toThrow();
  });
  it("rejects invalid calendar dates",()=>{
    expect(validReviewDate("2026-12-28")).toBe(true);
    expect(validReviewDate("2026-02-30")).toBe(false);
    expect(validReviewDate("2026-2-01")).toBe(false);
  });
});
