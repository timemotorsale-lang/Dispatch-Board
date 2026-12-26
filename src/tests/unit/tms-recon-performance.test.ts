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
});
