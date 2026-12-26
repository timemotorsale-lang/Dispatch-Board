import { describe, expect, it } from "vitest";
import { canonicalCurrentBlockerStart, currentReconBlockerAges } from "@/server/tms-recon/blocker-evidence";
import type { LifecycleClockEvent } from "@/server/tms-recon/operations-intelligence";
const openedAt=new Date("2026-12-20T12:00:00Z"),now=new Date("2026-12-20T18:00:00Z");
const at=(m:number)=>new Date(+openedAt+m*60000);
const parts:LifecycleClockEvent={sequence:9,eventType:"STAGE_MOVED",fromStage:"REPAIR_EXECUTION",toStage:"PARTS_RESOURCE_READINESS",fromOperatingState:"ACTIVE",toOperatingState:"WAITING",occurredAt:at(180),payload:{returnReason:"PARTS_NOT_READY"}};
const draft:LifecycleClockEvent={sequence:10,eventType:"DRAFT_SAVED",fromStage:parts.toStage,toStage:parts.toStage,fromOperatingState:"WAITING",toOperatingState:"WAITING",occurredAt:at(220)};
const life={version:10,stage:"PARTS_RESOURCE_READINESS",operatingState:"WAITING",blockerCodes:["BLK-WAITING_PARTS"],events:[draft,parts]};
describe("Recon exact current blocker evidence",()=>{
  it("anchors a current canonical return even with older missing history; benign drafts do not reset the hold",()=>{
    expect(canonicalCurrentBlockerStart(life,openedAt,now)).toEqual({code:"BLK-WAITING_PARTS",at:at(180)});
    expect(currentReconBlockerAges({openedAt,now,codes:["BLK-WAITING_PARTS","WAITING_PARTS","WAITING_ASSIGNMENT"],lifecycle:life,jobs:[]})).toEqual({"BLK-WAITING_PARTS":{minutes:180,source:"Current canonical hold"}});
  });
  it("rejects missing/stale revision, unknown mutation, wrong reason, future or inconsistent event and absent current code",()=>{
    for(const bad of [{...life,version:11},{...life,events:[{...draft,sequence:11},parts],version:11},{...life,events:[{...draft,eventType:"UNKNOWN"},parts]},{...life,events:[draft,{...parts,payload:{returnReason:"OTHER"}}]},{...life,events:[{...draft,occurredAt:at(400)},parts]},{...life,events:[{...draft,occurredAt:at(100)},parts]},{...life,blockerCodes:[]},{...life,operatingState:"ACTIVE"}])expect(canonicalCurrentBlockerStart(bad,openedAt,now)).toBeNull();
  });
  it("times exact scope-change and QC failure events, not a guessed stage start",()=>{
    const scope={version:1,stage:"FINDINGS_REPAIR_PLAN",operatingState:"BLOCKED",blockerCodes:["BLK-SCOPE-CHANGED"],events:[{sequence:1,eventType:"SCOPE_CHANGE_SUBMITTED",fromStage:"REPAIR_EXECUTION",toStage:"FINDINGS_REPAIR_PLAN",fromOperatingState:"ACTIVE",toOperatingState:"BLOCKED",occurredAt:at(300),payload:{scopeChangeId:"scope"}}]};
    const qc={version:2,stage:"REPAIR_EXECUTION",operatingState:"REWORK",blockerCodes:["BLK-QC-FAILED"],events:[{sequence:2,eventType:"QC_FAILED_REWORK",fromStage:"QUALITY_CONTROL_ROAD_TEST",toStage:"REPAIR_EXECUTION",fromOperatingState:"ACTIVE",toOperatingState:"REWORK",occurredAt:at(330),payload:{inspectionId:"inspection"}}]};
    expect(canonicalCurrentBlockerStart(scope,openedAt,now)).toEqual({code:"BLK-SCOPE-CHANGED",at:at(300)});
    expect(canonicalCurrentBlockerStart(qc,openedAt,now)).toEqual({code:"BLK-QC-FAILED",at:at(330)});
  });
  it("reports presentation and unresolved QC evidence separately; deferred/revoked cycles and invalid timestamps are unknown",()=>{
    const base={openedAt,now,codes:["WAITING_APPROVAL","QC_FAILED","WAITING_VENDOR"],lifecycle:null,estimate:{status:"PRESENTED",presentedAt:at(240),authorizations:[]},jobs:[{qcFailedAt:at(300),qcPassedAt:null},{qcFailedAt:at(200),qcPassedAt:at(220)},{qcFailedAt:at(270),qcPassedAt:null}]};
    expect(currentReconBlockerAges(base)).toEqual({WAITING_APPROVAL:{minutes:120,source:"Since current estimate presented"},QC_FAILED:{minutes:90,source:"Oldest recorded unresolved QC failure"}});
    expect(currentReconBlockerAges({...base,estimate:{...base.estimate,authorizations:[{disposition:"DEFERRED"}]},jobs:[{qcFailedAt:at(400),qcPassedAt:null}]})).toEqual({});
  });
});

describe("Historical typed hold episodes",()=>{
  const complete=(sequence:number,fromStage:string,fromOperatingState:string,toStage:string,minute:number):LifecycleClockEvent=>({sequence,eventType:"STAGE_COMPLETED",fromStage,toStage,fromOperatingState,toOperatingState:"ACTIVE",occurredAt:at(minute),payload:{decision:{allowed:true}}});
  it("uses explicit canonical clear after contiguous draft, not stage age",async()=>{
    const {verifiedHistoricalBlockerEpisodes}=await import("@/server/tms-recon/blocker-evidence");
    const exit=complete(11,parts.toStage!,"WAITING","DISPATCH_WORK_STAGING",260);
    expect(verifiedHistoricalBlockerEpisodes([exit,parts,draft],openedAt,now)).toEqual([{code:"BLK-WAITING_PARTS",startedAt:at(180).toISOString(),endedAt:at(260).toISOString(),minutes:80}]);
    expect(verifiedHistoricalBlockerEpisodes([parts,exit],openedAt,now)).toEqual([]);
    expect(verifiedHistoricalBlockerEpisodes([parts,draft,{...exit,payload:{}}],openedAt,now)).toEqual([]);
    expect(verifiedHistoricalBlockerEpisodes([parts,draft],openedAt,now)).toEqual([]);
  });
  it("keeps a repeated QC failure in one episode and retains completed evidence independently of later gaps",async()=>{
    const {verifiedHistoricalBlockerEpisodes}=await import("@/server/tms-recon/blocker-evidence");
    const failure:LifecycleClockEvent={sequence:1,eventType:"QC_FAILED_REWORK",fromStage:"QUALITY_CONTROL_ROAD_TEST",toStage:"REPAIR_EXECUTION",fromOperatingState:"ACTIVE",toOperatingState:"REWORK",occurredAt:at(60),payload:{inspectionId:"i1"}};
    const repeat:LifecycleClockEvent={...failure,sequence:2,fromStage:"REPAIR_EXECUTION",fromOperatingState:"REWORK",occurredAt:at(90),payload:{inspectionId:"i2"}};
    const partial:LifecycleClockEvent={...repeat,eventType:"QC_PASSED",sequence:3,occurredAt:at(120),payload:{inspectionId:"i3"}};
    const passed:LifecycleClockEvent={...partial,sequence:4,toStage:"QUALITY_CONTROL_ROAD_TEST",toOperatingState:"ACTIVE",occurredAt:at(150),payload:{inspectionId:"i4"}};
    expect(verifiedHistoricalBlockerEpisodes([failure,repeat,partial,passed,parts],openedAt,now)).toEqual([{code:"BLK-QC-FAILED",startedAt:at(60).toISOString(),endedAt:at(150).toISOString(),minutes:90}]);
    expect(verifiedHistoricalBlockerEpisodes([failure,{...repeat,sequence:1},passed],openedAt,now)).toEqual([]);
  });
});
