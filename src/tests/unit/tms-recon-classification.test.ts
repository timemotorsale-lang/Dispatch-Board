import { describe, expect, it } from "vitest";
import { assessReconTrack, type ReconTrackAssessment } from "@/server/tms-recon/classification";
const verified:ReconTrackAssessment={diagnosticCertainty:"CONFIRMED",estimatedCostCents:99_900,estimatedLaborMinutes:240,complexity:"STRAIGHTFORWARD",expectedCompletionBusinessMinutes:540,expectedPartsWaitBusinessDays:2,subletStatus:"NOT_REQUIRED",risk:{structural:false,airbagRestraint:false,flood:false,highVoltage:false},evidenceReferences:["diagnosis:verified","estimate:v2","assessment:verified"]};
const settings={rapidCapCents:100_000,rapidPartsWaitBusinessDays:3,rapidMaxLaborMinutes:540,rapidMaxCompletionBusinessMinutes:1620};
const classify=(patch:Partial<ReconTrackAssessment>={})=>assessReconTrack({...verified,...patch},settings);
describe("TMS Recon evidence-based classification",()=>{
  it("classifies complete verified straightforward work within limits as Rapid, including exact bounds",()=>{
    expect(classify()).toMatchObject({track:"RAPID",recommendedTrack:"RAPID",reasons:["RAPID_CRITERIA_MET"],missing:[],exceptionApplied:false});
    expect(classify({estimatedCostCents:100_000,expectedPartsWaitBusinessDays:3,estimatedLaborMinutes:540,expectedCompletionBusinessMinutes:1620})).toMatchObject({track:"RAPID"});
  });
  it.each([{diagnosticCertainty:null},{diagnosticCertainty:"UNCERTAIN"},{estimatedCostCents:null},{estimatedLaborMinutes:null},{complexity:null},{expectedCompletionBusinessMinutes:null},{expectedPartsWaitBusinessDays:null},{subletStatus:null},{evidenceReferences:[]}])("leaves material uncertainty explicitly unclassified: %j",patch=>{
    expect(classify(patch as Partial<ReconTrackAssessment>)).toMatchObject({track:"UNCLASSIFIED",exceptionApplied:false});
  });
  it("keeps unknown risk distinct from no risk and rejects missing malformed amounts",()=>{
    expect(classify({risk:{...verified.risk,highVoltage:null}})).toMatchObject({track:"UNCLASSIFIED",missing:["HIGH_VOLTAGE_CONCERN"]});
    expect(classify({estimatedCostCents:NaN,estimatedLaborMinutes:-1})).toMatchObject({track:"UNCLASSIFIED",missing:["ESTIMATED_COST","ESTIMATED_LABOR"]});
  });
  it.each(["structural","airbagRestraint","flood","highVoltage"] as const)("forces Full for a verified %s risk, even if an override was requested",risk=>{
    const result=assessReconTrack({...verified,estimatedCostCents:null,risk:{...verified.risk,[risk]:true}},settings,{override:{authorized:true,reason:"manager approval"}});expect(result).toMatchObject({track:"FULL",recommendedTrack:"FULL",missing:["ESTIMATED_COST"],exceptionApplied:false});
    expect(assessReconTrack({...verified,risk:{...verified.risk,[risk]:true},evidenceReferences:[]},settings)).toMatchObject({track:"UNCLASSIFIED"});
  });
  it.each([{estimatedCostCents:100_001},{expectedPartsWaitBusinessDays:3.01},{complexity:"COMPLEX"},{subletStatus:"UNAVAILABLE"},{estimatedLaborMinutes:541},{expectedCompletionBusinessMinutes:1621}])("escalates verified Rapid to Full after changed evidence: %j",patch=>{
    expect(assessReconTrack({...verified,...patch} as ReconTrackAssessment,settings,{previousTrack:"RAPID"})).toMatchObject({track:"FULL",exceptionApplied:false});
  });
  it("does not downgrade Full automatically; a reasoned, authorized cost-only exception is permitted",()=>{
    expect(assessReconTrack(verified,settings,{previousTrack:"FULL"})).toMatchObject({track:"FULL",recommendedTrack:"RAPID",reasons:["FULL_REVIEW_REQUIRED"]});
    const expensive={...verified,estimatedCostCents:120_000};
    expect(assessReconTrack(expensive,settings,{override:{authorized:false,reason:"review"}})).toMatchObject({track:"FULL"});
    expect(assessReconTrack(expensive,settings,{override:{authorized:true,reason:" "}})).toMatchObject({track:"FULL"});
    expect(assessReconTrack(expensive,settings,{override:{authorized:true,reason:"Manager verified straightforward above-cap work."}})).toMatchObject({track:"RAPID",recommendedTrack:"FULL",exceptionApplied:true});
    expect(assessReconTrack({...expensive,expectedPartsWaitBusinessDays:8},settings,{override:{authorized:true,reason:"manager review"}})).toMatchObject({track:"FULL",exceptionApplied:false});
  });
  it("invalid settings are refused rather than making all work eligible",()=>{
    expect(()=>assessReconTrack(verified,{...settings,rapidCapCents:-1})).toThrow("invalid");
  });
});
