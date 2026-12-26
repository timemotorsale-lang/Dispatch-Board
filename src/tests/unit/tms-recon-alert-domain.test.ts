import {describe,it,expect} from "vitest";
import {deriveReconAlerts,reconAlertInBusinessHours,reconInternalAlertsEnabled,type ReconAlertSource} from "@/server/tms-recon/alert-domain";
import {DEFAULT_RECON_SETTINGS as settings} from "@/server/tms-recon/settings";
const at=(s:string)=>new Date(s);
const now=at("2026-12-23T23:00:00Z");
const base:ReconAlertSource={id:"ro",locationId:"loc",ownerId:"owner",origin:"CUSTOMER_REPAIR",closed:false,targetAt:at("2026-12-24T21:00:00Z"),stage:"DIAGNOSIS",stageStartedAt:at("2026-12-23T15:00:00Z"),scopeVersion:1,stageActorId:"owner",promisedAt:null,promiseActorId:"owner",estimate:null,dispatches:[],parts:[],qc:[],rework:null,ready:null};
const kinds=(source:ReconAlertSource,clock=now)=>deriveReconAlerts(source,clock,settings).map(a=>a.kind);
describe("Recon internal alerts",()=>{
  it("keeps independent internal flag off unless both explicit LIVE",()=>{
    expect(reconInternalAlertsEnabled({TMS_RECON_BOARD:"LIVE"})).toBe(false);
    expect(reconInternalAlertsEnabled({TMS_RECON_BOARD:"LIVE",TMS_RECON_INTERNAL_ALERTS:"LIVE"})).toBe(true);
  });
  it("holds outside staffed hours including weekend",()=>{
    expect(reconAlertInBusinessHours(at("2026-12-23T15:00:00Z"),settings)).toBe(true);
    expect(reconAlertInBusinessHours(at("2026-12-23T14:59:59Z"),settings)).toBe(false);
    expect(reconAlertInBusinessHours(at("2026-12-26T17:00:00Z"),settings)).toBe(false);
  });
  it("tracks exact approval cycle, staffed thresholds, and accepted resolution",()=>{
    const estimate={id:"e",version:1,status:"PRESENTED",presentedAt:at("2026-12-23T15:00:00Z"),authorId:"owner",decision:null};
    expect(kinds({...base,estimate},at("2026-12-23T18:59:59Z"))).toEqual(["APPROVAL"]);
    expect(kinds({...base,estimate},at("2026-12-23T19:00:00Z"))).toEqual(["APPROVAL","APPROVAL_ESCALATION_1"]);
    expect(kinds({...base,estimate})).toEqual(["APPROVAL","APPROVAL_ESCALATION_1","APPROVAL_ESCALATION_2"]);
    expect(kinds({...base,estimate:{...estimate,decision:{id:"d",disposition:"APPROVED",at:now,actorId:"owner"}}})).toEqual([]);
    expect(deriveReconAlerts({...base,estimate:{...estimate,id:"e2"}},now,settings)[0].key).not.toBe(deriveReconAlerts({...base,estimate},now,settings)[0].key);
  });
  it("detects repeat failure once until pass and excludes ambiguous versions",()=>{
    const failure=(version:number)=>({id:"i"+version,version,at:at("2026-12-23T16:00:00Z"),actorId:"owner",disposition:"FAILED"});
    const qc=(inspections:ReturnType<typeof failure>[])=>({...base,qc:[{jobId:"job",inspections}]});
    expect(kinds(qc([failure(1),failure(2),failure(3)]))).toEqual(["QC_FAILED","QC_REPEAT_FAILURE"]);
    expect(kinds(qc([failure(1),failure(3)]))).toEqual(["QC_FAILED"]);
    expect(kinds(qc([failure(1),failure(2),{...failure(3),disposition:"PASSED"}]))).toEqual([]);
    expect(kinds(qc([failure(1),{...failure(2),disposition:"PASSED"},failure(3)]))).toEqual(["QC_FAILED"]);
  });
  it("deduplicates receipt identity and clears alerts for closed orders",()=>{
    const receipt={id:"r",at:at("2026-12-23T16:00:00Z"),actorId:"owner"};
    const order={...base,parts:[{id:"p",status:"NEEDED",requiredAt:at("2026-12-23T16:00:00Z"),required:1,reserved:0,actorId:"owner",receipts:[receipt,receipt]}]};
    expect(kinds(order)).toEqual(["PARTS_REQUIRED_LATE","PARTS_RECEIVED"]);
    expect(kinds({...order,closed:true})).toEqual([]);
  });
});
