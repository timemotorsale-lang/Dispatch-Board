import {describe,expect,it} from "vitest";
import {currentTrackBasis} from "@/server/tms-recon/track-evidence";
import {normalizeReconAssessment,estimateLaborMinutes} from "@/server/tms-recon/overlay-service";
const now=new Date("2026-12-26T12:00:00Z");
const evidence={id:"order",diagnosisVersions:[],estimateVersions:[],partDemands:[],vendorWorks:[],shopReconLifecycle:null};
describe("track evidence reconciliation",()=>{
  it("invalidates a previous assessment on settings or exact scope change",()=>{
    const original=currentTrackBasis(evidence,"org",1,now).evidenceFingerprint;
    expect(currentTrackBasis(evidence,"org",1,now).evidenceFingerprint).toBe(original);
    expect(currentTrackBasis(evidence,"org",2,now).evidenceFingerprint).not.toBe(original);
    expect(currentTrackBasis({...evidence,shopReconLifecycle:{scopeVersion:2,organizationId:"org",locationId:"store"}},"org",1,now).evidenceFingerprint).not.toBe(original);
  });
  it("accepts only explicit evidence attestations and never caller-defined estimate cost",()=>{
    const input={expectedVersion:0,idempotencyKey:"test",reason:"Verified in synthetic inspection",complexity:null,expectedCompletionBusinessMinutes:null,expectedPartsWaitBusinessDays:null,subletStatus:null,risk:{structural:null,airbagRestraint:null,flood:null,highVoltage:null}};
    expect(normalizeReconAssessment(input)).toMatchObject({expectedVersion:0,override:false});
    expect(()=>normalizeReconAssessment({...input,estimatedCostCents:0})).toThrow("server-derived");
    expect(()=>normalizeReconAssessment({...input,risk:{...input.risk,structural:undefined}})).toThrow("explicitly");
    expect(estimateLaborMinutes([{type:"LABOR",laborGuideMinutes:30}])).toBe(30);
    expect(estimateLaborMinutes([{type:"LABOR"}])).toBeNull();
  });
});
