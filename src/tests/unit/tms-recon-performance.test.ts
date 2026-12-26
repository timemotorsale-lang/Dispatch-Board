import {hashEnterpriseCommand} from "@/server/enterprise-command/domain";
import { describe,it,expect } from "vitest";
import { projectReconPerformance,verifiedFrontline,trackAt,historicalStageMinutes,type PerformanceOrder,type PerformanceUnit } from "@/server/tms-recon/performance-domain";
const d=(s:string)=>new Date(`${s}T15:00:00.000Z`);
const now=d("2026-12-26"),from=d("2026-11-26"),to=new Date(+now+1);
const open=d("2026-12-01"),exit=d("2026-12-03");
const track={track:"RAPID",assessedAt:open,scopeVersion:1,assessment:{decision:{track:"RAPID"},basis:{scopeVersion:1}},evidenceFingerprint:hashEnterpriseCommand({scopeVersion:1})};
function row(overrides:Partial<PerformanceOrder>={}):PerformanceOrder {return {id:"ro1",reference:"RO-1",label:"2019 Honda Pilot",locationId:"a",location:"Shop",origin:"CUSTOMER_REPAIR",stage:"INTAKE",operatingState:"ACTIVE",openedAt:open,closedAt:null,promisedAt:exit,track:null,lifecycle:null,closure:null,jobs:[],estimates:[],vendors:[],milestones:[],comebackCases:[],...overrides};}
function unit(overrides:Partial<PerformanceUnit>={}):PerformanceUnit{return {id:"unit1",reference:"I1",label:"Honda",locationId:"a",location:"Shop",acquiredAt:open,closedAt:null,events:[{version:1,commandType:"AUTHORIZE_RELEASE",toStage:"FRONTLINE_READY",toState:"ACTIVE",occurredAt:d("2026-12-02"),snapshot:{authorizedAt:d("2026-12-02").toISOString()}},{version:2,commandType:"POST_RELEASE_VERIFY",toStage:"POST_RELEASE_VERIFICATION",toState:"COMPLETED",occurredAt:exit,snapshot:{observedAt:exit.toISOString(),physicalAvailable:true,internalAvailable:true,digitalAvailable:true}}],orders:[{openedAt:open,track,lifecycleScopeVersion:1}],...overrides};}
const metric=(report:ReturnType<typeof projectReconPerformance>,key:string)=>report.all.find(m=>m.key===key)!;
describe("TMS recon evidence performance",()=>{
  it("does not count unverified closure, current cancellation, or an exit after the date",()=>{
    const closed=row({id:"closed",closedAt:exit,stage:"CLOSED",operatingState:"CLOSED",closure:{type:"CLOSED",resultingStage:"CLOSED",keysVerified:true,occurredAt:exit}}),unknown=row({id:"unknown",closedAt:exit,stage:"CLOSED"}),cancelled=row({id:"cancelled",stage:"CANCELLED"});
    const report=projectReconPerformance([closed,closed,unknown,cancelled,row()],[],from,to,now);
    expect(metric(report,"completed").value).toBe(1);expect(metric(report,"turnaround").value).toBe(2880);expect(metric(report,"unverified-closure").value).toBe(1);expect(metric(report,"open").value).toBe(1);expect(metric(report,"age-D16_30").recordCount).toBe(1);expect(metric(report,"on-time").value).toBe(100);expect(metric(report,"vendor-wait").value).toBeNull();
  });
  it("deduplicates unit cycles, separates scope conflicts and only accepts verified physical/internal/digital availability",()=>{
    const good=unit(),bad=unit({id:"unit2",events:good.events.slice(0,1)}),mixed=unit({id:"unit3",orders:[...good.orders,{openedAt:open,track,lifecycleScopeVersion:2}]}),noDigital=unit({id:"unit4",events:good.events.map(e=>e.version===2?{...e,snapshot:{...e.snapshot,digitalAvailable:false}}:e)});
    expect(verifiedFrontline(noDigital,now)).toBeNull();
    const report=projectReconPerformance([], [good,good,bad,mixed,noDigital],from,to,now);
    expect(metric(report,"t2l-RAPID")).toMatchObject({value:2880,verified:1,eligible:3});expect(metric(report,"slowest-RAPID").recordCount).toBe(1);expect(metric(report,"t2l-UNCLASSIFIED").verified).toBe(1);expect(metric(report,"t2l-FULL").value).toBeNull();
  });
  it("refuses retroactive classification or a gap in frontline evidence",()=>{
    expect(trackAt({...track,assessedAt:exit},1,open)).toBe("UNCLASSIFIED");
    expect(trackAt(track,2,exit)).toBe("UNCLASSIFIED");
    expect(verifiedFrontline(unit({events:[{...unit().events[1],version:2}]}),now)).toBeNull();
  });
  it("uses first-pass QC, distinct failures and actual immutable labor evidence",()=>{
    const r=row({jobs:[{id:"job1",jobNumber:"1",status:"QC_PASSED",laborGuideMinutes:120,qcPassedAt:exit,inspections:[{id:"i1",version:1,disposition:"FAILED",inspectedAt:d("2026-12-02")},{id:"i2",version:2,disposition:"PASSED",inspectedAt:exit}],clocks:[{technicianUserId:"tech",state:"FINISHED",startedAt:open,finishedAt:exit,accumulatedMinutes:100}],events:[{technicianUserId:"tech",eventType:"START",occurredAt:open,correctionMinutes:null},{technicianUserId:"tech",eventType:"FINISH",occurredAt:exit,correctionMinutes:null}]}],comebackCases:[{id:"cb1",caseNumber:"CB-1",originalRepairJobId:"job1",reportedAt:exit}]});
    const report=projectReconPerformance([r],[],from,to,now);expect(metric(report,"first-pass").value).toBe(0);expect(metric(report,"rework").value).toBe(1);expect(metric(report,"labor").value).toBe(100);expect(metric(report,"efficiency").value).toBe(120);expect(metric(report,"comebacks").value).toBe(1);
  });
  it("requires a contiguous canonical timeline rather than reverse engineering today's stage",()=>{
    expect(historicalStageMinutes(row(),exit)).toBeNull();
    const l={id:"life",scopeVersion:1,stage:"VEHICLE_HANDOVER_SHOP_EXIT",operatingState:"CLOSED",stageStartedAt:exit,events:[{sequence:1,eventType:"INITIALIZED",fromStage:null,toStage:"SERVICE_RECON_JOB_INTAKE",fromOperatingState:null,toOperatingState:"ACTIVE",occurredAt:open},{sequence:2,eventType:"STAGE_COMPLETED",fromStage:"SERVICE_RECON_JOB_INTAKE",toStage:"VEHICLE_HANDOVER_SHOP_EXIT",fromOperatingState:"ACTIVE",toOperatingState:"CLOSED",occurredAt:exit}]};
    expect(historicalStageMinutes(row({lifecycle:l}),exit)?.totals.intake).toBe(2880);expect(historicalStageMinutes(row({lifecycle:{...l,events:l.events.map((e,i)=>i?{...e,sequence:3}:e)}}),exit)).toBeNull();
  });
  it("corroborates immutable original promise evidence and excludes missing, late and conflicting records",()=>{
    const closed=row({closedAt:exit,stage:"CLOSED",operatingState:"CLOSED",closure:{type:"CLOSED",resultingStage:"CLOSED",keysVerified:true,occurredAt:exit},promisedAt:d("2026-12-02"),originalPromise:{at:d("2026-12-02"),recordedAt:open}});
    const missing={...closed,id:"legacy",originalPromise:null};
    const future={...closed,id:"future",originalPromise:{at:d("2026-12-02"),recordedAt:d("2026-12-04")}};
    const conflicting={...closed,id:"conflicting",promisedAt:exit};
    const report=projectReconPerformance([closed,missing,future,conflicting],[],from,to,now);
    expect(metric(report,"on-time").value).toBe(25);
    expect(metric(report,"on-time-original")).toMatchObject({value:0,eligible:4,verified:1,recordCount:4});
    expect(metric(report,"on-time-original").details.map(x=>x.value)).toEqual([0,null,null,null]);
    expect(metric(report,"on-time-original").details[3].note).toContain("conflicts with recorded intake promise");
  });
  it("measures revised commitments separately without retroactively changing the intake baseline",()=>{
    const original=d("2026-12-02"),deadline=d("2026-12-04"),later=d("2026-12-09");
    const revision={version:1,promisedAt:deadline.toISOString(),priorPromiseAt:original.toISOString(),occurredAt:d("2026-12-02").toISOString(),actorUserId:"advisor",channel:"PHONE" as const,reason:"Parts",contactEvidence:"Call"};
    const closed=row({closedAt:exit,stage:"CLOSED",operatingState:"CLOSED",closure:{type:"CLOSED",resultingStage:"CLOSED",keysVerified:true,occurredAt:exit},promisedAt:original,originalPromise:{at:original,recordedAt:open},customerPromiseHistory:{state:"REVISED",version:2,originalPromiseAt:original.toISOString(),currentPromiseAt:later.toISOString(),revisions:[revision,{...revision,version:2,occurredAt:d("2026-12-05").toISOString(),priorPromiseAt:deadline.toISOString(),promisedAt:later.toISOString()}]}});
    const report=projectReconPerformance([closed],[],from,to,now);
    expect(metric(report,"on-time-original").value).toBe(0);
    expect(metric(report,"on-time-revised")).toMatchObject({value:100,eligible:1,verified:1});expect(metric(report,"on-time-revised").details[0].note).toContain("v1");
    const unavailable={...closed,customerPromiseHistory:undefined};expect(metric(projectReconPerformance([unavailable],[],from,to,now),"on-time-revised").value).toBeNull();
  });
  it("attributes recorded labor and solo guide efficiency but never duplicates shared guide minutes",()=>{
    const clock=(technicianUserId:string,accumulatedMinutes:number)=>({technicianUserId,state:"FINISHED",startedAt:open,finishedAt:exit,accumulatedMinutes});
    const events=(technicianUserId:string)=>[{technicianUserId,eventType:"START",occurredAt:open,correctionMinutes:null},{technicianUserId,eventType:"FINISH",occurredAt:exit,correctionMinutes:null}];
    const solo={id:"solo",jobNumber:"1",status:"QC_PASSED",laborGuideMinutes:120,qcPassedAt:exit,inspections:[],clocks:[clock("a",100)],events:events("a")};
    const shared={...solo,id:"shared",jobNumber:"2",laborGuideMinutes:100,clocks:[clock("a",40),clock("b",60)],events:[...events("a"),...events("b")]};
    const incomplete={...solo,id:"incomplete",jobNumber:"3",clocks:[clock("b",20)],events:[]};
    const order=row({jobs:[solo,shared,incomplete]});
    const report=projectReconPerformance([order],[],from,to,now,new Map([["a","Tech A"],["b","Tech B"]]));
    expect(metric(report,"tech-labor-a")).toMatchObject({value:140,eligible:2,verified:2});
    expect(metric(report,"tech-efficiency-a")).toMatchObject({value:120,eligible:2,verified:1});
    expect(metric(report,"tech-labor-b")).toMatchObject({value:60,eligible:2,verified:1});
    expect(metric(report,"tech-efficiency-b")).toMatchObject({value:null,eligible:2,verified:0});
    expect(metric(report,"labor").value).toBe(200);
    expect(projectReconPerformance([order],[],from,to,now).technicians).toEqual([]);
  });
  it("counts exact canonical reopen as open despite retained terminal lifecycle, but not unrelated conflicts",()=>{
    const lifecycle={id:"life",scopeVersion:1,stage:"VEHICLE_HANDOVER_SHOP_EXIT",operatingState:"CLOSED",stageStartedAt:exit,events:[]};
    const reopened=row({stage:"HANDOFF",operatingState:"ACTIVE",lifecycle,closure:{type:"REOPENED",resultingStage:"HANDOFF",keysVerified:false,occurredAt:exit}});
    const other=row({id:"other",stage:"HANDOFF",operatingState:"ACTIVE",lifecycle,closure:null});
    const legacy={...reopened,id:"legacy-reopened",lifecycle:{...lifecycle,stage:"DIAGNOSIS"}};
    const report=projectReconPerformance([reopened,other,legacy],[],from,to,now);
    expect(metric(report,"open").value).toBe(2);expect(metric(report,"open").details.map(d=>d.targetId)).toEqual([reopened.id,legacy.id]);expect(metric(report,"completed").value).toBe(0);
  });
});
