import {normalizeReconSettings} from "@/server/tms-recon/settings";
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
    const good=unit(),bad=unit({id:"unit2",events:good.events.slice(0,1)}),mixed=unit({id:"unit3",orders:[...good.orders,{openedAt:open,track,lifecycleScopeVersion:2}]}),noDigital=unit({id:"unit4",events:good.events.map(e=>e.version===2?{...e,snapshot:{...(e.snapshot as Record<string,unknown>),digitalAvailable:false}}:e)});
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
describe("V2 approval reporting",()=>{
  const present=d("2026-12-02"), expires=d("2027-01-01"), decision=d("2026-12-04");
  const e=(id:string,version:number,disposition?:string,overrides:Partial<PerformanceOrder["estimates"][number]>={}):PerformanceOrder["estimates"][number]=>({id,version,status:"PRESENTED",presentedAt:present,createdAt:present,expiresAt:expires,decisions:disposition?[{disposition,decidedAt:decision,createdAt:decision}]:[],...overrides});
  it("deduplicates by RO, uses exact latest presented revision, and separates full, partial, and uncertain evidence",()=>{
    const full=row({id:"full",estimates:[e("full-e",1,"ACCEPTED")]});
    const revised=row({id:"revised",estimates:[e("old",1,"ACCEPTED",{status:"SUPERSEDED"}),e("new",2)]});
    const part=row({id:"part",estimates:[e("part-e",1,"PARTIAL")]});
    const declined=row({id:"declined",estimates:[e("declined-e",1,"DECLINED")]});
    const conflict=row({id:"conflict",estimates:[e("bad",1,"ACCEPTED",{associationConflict:true})]});
    const late=row({id:"late",estimates:[e("late-e",1,"ACCEPTED",{decisions:[{disposition:"ACCEPTED",decidedAt:decision,createdAt:d("2026-12-29")}]})]});
    const draft=row({id:"draft",estimates:[e("draft-e",1,undefined,{status:"DRAFT"})]});
    const inventory=row({id:"inventory",origin:"INVENTORY_RECON",estimates:[e("inventory-e",1,"ACCEPTED")]});
    const report=projectReconPerformance([full,full,revised,part,declined,conflict,late,draft,inventory],[],from,to,now);
    expect(metric(report,"customer-approval-any")).toMatchObject({value:40,eligible:6,verified:5,numerator:2,denominator:5});
    expect(metric(report,"customer-approval-full")).toMatchObject({value:20,numerator:1,denominator:5});
    expect(metric(report,"customer-approval-partial")).toMatchObject({value:20,numerator:1,denominator:5});
    expect(metric(report,"inventory-approval-full")).toMatchObject({value:100,denominator:1});
    expect(metric(report,"customer-approval-any").details.find(x=>x.id==="revised")?.note).toContain("v2: no recorded decision");
    expect(metric(report,"customer-approval-any").details.find(x=>x.id==="late")?.value).toEqual(0);
  });
  it("keeps prior-period decisions stable, excludes conflicting and expired approval evidence, and preserves empty denominators",()=>{
    const earlier=d("2026-11-12"),priorDecision=d("2026-11-15");
    const prior=row({id:"prior",openedAt:d("2026-11-01"),estimates:[e("prior-e",1,undefined,{presentedAt:earlier,createdAt:earlier,decisions:[{disposition:"ACCEPTED",decidedAt:priorDecision,createdAt:d("2026-12-01")}]})]});
    const revoked=row({id:"revoked",estimates:[e("r",1,"ACCEPTED",{decisions:[{disposition:"ACCEPTED",decidedAt:decision,createdAt:decision},{disposition:"REVOKED",decidedAt:d("2026-12-07"),createdAt:d("2026-12-07")}]})]});
    const expired=row({id:"expired",estimates:[e("expired-e",1,"ACCEPTED",{expiresAt:d("2026-12-03")})]});
    const tied=row({id:"tied",estimates:[e("tied-e",1,undefined,{decisions:[{disposition:"ACCEPTED",decidedAt:decision,createdAt:decision},{disposition:"DECLINED",decidedAt:decision,createdAt:decision}]})]});
    const report=projectReconPerformance([prior,revoked,expired,tied],[],from,to,now);
    expect(metric(report,"customer-approval-any")).toMatchObject({value:0,eligible:3,verified:1,previous:0,previousEligible:1,previousVerified:1});
    expect(report.priorMetrics.find(m=>m.key==="prior-customer-approval-any")?.details[0].note).toContain("no recorded decision");
    expect(metric(report,"inventory-approval-any")).toMatchObject({value:null,denominator:0});
  });
});
describe("M5 historical cohort reconciliation",()=>{
  const closed=(id:string,openedAt:Date,closedAt:Date,overrides:Partial<PerformanceOrder>={}):PerformanceOrder=>row({id,reference:id,openedAt,closedAt,stage:"CLOSED",operatingState:"CLOSED",closure:{type:"CLOSED",resultingStage:"CLOSED",keysVerified:true,occurredAt:closedAt},...overrides});
  const priorMetric=(report:ReturnType<typeof projectReconPerformance>,key:string)=>report.priorMetrics.find(m=>m.key===`prior-${key}`)!;
  const plus=(at:Date,minutes:number)=>new Date(+at+minutes*60_000);
  it("reconciles current and prior completion drilldowns, exact half-open boundaries and unverified closure",()=>{
    const prior1=closed("prior-one",d("2026-11-02"),d("2026-11-03")),prior2=closed("prior-two",d("2026-11-21"),d("2026-11-25"));
    const boundary=closed("boundary",d("2026-11-25"),from),current=closed("current",d("2026-12-01"),d("2026-12-04"));
    const outdated=closed("before-prior",d("2026-10-01"),d("2026-10-25"));
    const reopened=closed("reopened",d("2026-11-01"),exit,{closedAt:null,stage:"HANDOFF",operatingState:"ACTIVE",closure:{type:"REOPENED",resultingStage:"HANDOFF",keysVerified:false,occurredAt:exit}});
    const unknown=closed("unknown",open,exit,{closure:null});
    const cutoff=closed("cutoff",open,to);
    const report=projectReconPerformance([prior1,prior2,boundary,current,current,outdated,reopened,unknown,cutoff],[],from,to,now);
    expect(metric(report,"completed")).toMatchObject({value:2,previous:2,verified:2,eligible:2,previousVerified:2,previousEligible:2,comparisonKey:"prior-completed"});
    expect(metric(report,"completed").details.map(d=>d.targetId)).toEqual(["boundary","current"]);
    expect(priorMetric(report,"completed")).toMatchObject({value:2,recordCount:2,comparisonKey:"completed",isPrior:true});
    expect(priorMetric(report,"completed").details.map(d=>d.targetId)).toEqual(["prior-one","prior-two"]);
    expect(metric(report,"turnaround").value).toBe(2880);
    expect(metric(report,"turnaround").previous).toBe(3600);
    expect(priorMetric(report,"turnaround").details.map(d=>d.value)).toEqual([1440,5760]);
    expect(metric(report,"open").details.map(d=>d.targetId)).toEqual(["reopened"]);
    expect(metric(report,"unverified-closure").details.map(d=>d.targetId)).toEqual(["unknown"]);
    for(const m of report.all.filter(m=>m.previous!==undefined)){
      const prior=priorMetric(report,m.key);
      expect([prior.value,prior.verified,prior.eligible,prior.comparisonKey]).toEqual([m.previous,m.previousVerified,m.previousEligible,m.key]);
      expect(prior.details).toHaveLength(prior.recordCount);
    }
    expect(new Set(report.priorMetrics.map(m=>m.key)).size).toBe(report.priorMetrics.length);
  });
  it("reconciles a multi-cycle frontline sample, previous median and slowest rounded-up decile without counting missing evidence",()=>{
    const cycles=(id:string,acquiredAt:Date,days:number,verified=true):PerformanceUnit=>{
      const verifiedAt=plus(acquiredAt,days*1440),authorized=plus(verifiedAt,-60);
      const assessed={...track,assessedAt:acquiredAt};
      return unit({id,reference:id,acquiredAt,orders:[{openedAt:acquiredAt,track:assessed,lifecycleScopeVersion:1}],events:[
        {version:1,commandType:"AUTHORIZE_RELEASE",toStage:"FRONTLINE_READY",toState:"ACTIVE",occurredAt:authorized,snapshot:{authorizedAt:authorized.toISOString()}},
        ...(verified?[{version:2,commandType:"POST_RELEASE_VERIFY",toStage:"POST_RELEASE_VERIFICATION",toState:"COMPLETED",occurredAt:verifiedAt,snapshot:{observedAt:verifiedAt.toISOString(),physicalAvailable:true,internalAvailable:true,digitalAvailable:true}}]:[])
      ]});
    };
    const current=Array.from({length:11},(_,i)=>cycles(`current-${i+1}`,open,i+1));
    const prior=[cycles("prior-3",d("2026-11-01"),3),cycles("prior-5",d("2026-11-01"),5),cycles("prior-unknown",d("2026-11-01"),6,false)];
    const unknown=cycles("current-unknown",open,1,false);
    const report=projectReconPerformance([], [...current,current[10],unknown,...prior],from,to,now);
    const currentMedian=metric(report,"t2l-RAPID"),previousMedian=priorMetric(report,"t2l-RAPID"),slow=metric(report,"slowest-RAPID");
    expect(currentMedian).toMatchObject({value:6*1440,eligible:12,verified:11,recordCount:12,previous:4*1440,previousVerified:2,previousEligible:3});
    expect(previousMedian).toMatchObject({value:4*1440,eligible:3,verified:2,recordCount:3});
    expect(previousMedian.details.map(d=>[d.targetId,d.value])).toEqual([["prior-3",4320],["prior-5",7200],["prior-unknown",null]]);
    expect(slow).toMatchObject({value:10.5*1440,eligible:12,verified:11,recordCount:2});
    expect(slow.details.map(d=>d.targetId)).toEqual(["current-11","current-10"]);
    expect(metric(report,"t2l-FULL").value).toBeNull();
  });
  it("reconciles complete elapsed stage history separately from active time, typed wait, and overlapping approval/vendor intervals",()=>{
    const end=plus(open,600);
    const lifecycle:NonNullable<PerformanceOrder["lifecycle"]>={id:"life",scopeVersion:1,stage:"VEHICLE_HANDOVER_SHOP_EXIT",operatingState:"CLOSED",stageStartedAt:end,events:[
      {sequence:1,eventType:"INITIALIZED",fromStage:null,toStage:"SERVICE_RECON_JOB_INTAKE",fromOperatingState:null,toOperatingState:"ACTIVE",occurredAt:open},
      {sequence:2,eventType:"STAGE_COMPLETED",fromStage:"SERVICE_RECON_JOB_INTAKE",toStage:"DIAGNOSIS",fromOperatingState:"ACTIVE",toOperatingState:"ACTIVE",occurredAt:plus(open,60)},
      {sequence:3,eventType:"STAGE_MOVED",fromStage:"DIAGNOSIS",toStage:"PARTS_RESOURCE_READINESS",fromOperatingState:"ACTIVE",toOperatingState:"WAITING",occurredAt:plus(open,180),payload:{returnReason:"PARTS_NOT_READY"}},
      {sequence:4,eventType:"STAGE_MOVED",fromStage:"PARTS_RESOURCE_READINESS",toStage:"TECHNICIAN_COMPLETION",fromOperatingState:"WAITING",toOperatingState:"ACTIVE",occurredAt:plus(open,360)},
      {sequence:5,eventType:"STAGE_COMPLETED",fromStage:"TECHNICIAN_COMPLETION",toStage:"QUALITY_CONTROL_ROAD_TEST",fromOperatingState:"ACTIVE",toOperatingState:"ACTIVE",occurredAt:plus(open,540)},
      {sequence:6,eventType:"RELEASED",fromStage:"QUALITY_CONTROL_ROAD_TEST",toStage:"VEHICLE_HANDOVER_SHOP_EXIT",fromOperatingState:"ACTIVE",toOperatingState:"CLOSED",occurredAt:end},
    ]};
    const r=closed("complete-timeline",open,end,{lifecycle,estimates:[
      {id:"est1",presentedAt:plus(open,60),decisions:[{disposition:"PARTIAL",decidedAt:plus(open,150)}]},
      {id:"est2",presentedAt:plus(open,120),decisions:[{disposition:"ACCEPTED",decidedAt:plus(open,180)}]},
    ],vendors:[
      {id:"vendor1",sentAt:plus(open,180),returnedAt:plus(open,300),status:"RETURNED",events:[{toStatus:"RETURNED",occurredAt:plus(open,300)}]},
      {id:"vendor2",sentAt:plus(open,270),returnedAt:plus(open,390),status:"RETURNED",events:[{toStatus:"RETURNED",occurredAt:plus(open,390)}]},
    ]});
    const unverified=closed("gap",open,end,{lifecycle:{...lifecycle,events:lifecycle.events.filter(e=>e.sequence!==3)},estimates:[{id:"missing",presentedAt:open,decisions:[]}],vendors:[{id:"missing",sentAt:open,returnedAt:plus(open,300),status:"RETURNED",events:[]}]});
    const report=projectReconPerformance([r,unverified],[],from,to,now);
    const expected={"stage-intake":60,"stage-inspection":120,"stage-approval":0,"stage-repair":360,"stage-qc":60,"stage-release":0,"column-check-in":180,"approval-response":120,"parts-wait":180,"vendor-wait":210,"active-time":420};
    for(const [key,value] of Object.entries(expected)){
      const m=metric(report,key);
      expect(m, key).toMatchObject({value,verified:1,eligible:2,recordCount:2});
      expect(m.details.map(d=>[d.targetId,d.value]),key).toEqual([["complete-timeline",value],["gap",null]]);
    }
    expect(report.stageMetrics.slice(0,6).reduce((sum,m)=>sum+(m.value??0),0)).toBe(600);
  });
});

describe("Enterprise recon production intelligence",()=>{
  const closed=(id:string,origin:string,arrivedAt:Date|null):PerformanceOrder=>row({id,origin,vehicleId:"v-"+id,closedAt:exit,stage:"CLOSED",operatingState:"CLOSED",closure:{type:"CLOSED",resultingStage:"CLOSED",keysVerified:true,occurredAt:exit},arrivedAt});
  it("separates inventory and customer turnaround, and counts unique open vehicles rather than ROs",()=>{
    const inventory=closed("inventory","INVENTORY_RECON",d("2026-12-02")),customer=closed("customer","CUSTOMER_REPAIR",open),missing=closed("missing","INVENTORY_RECON",null);
    const report=projectReconPerformance([inventory,customer,missing,row({id:"open1",vehicleId:"same"}),row({id:"open2",vehicleId:"same"})],[],from,to,now);
    expect(metric(report,"inventory-throughput").value).toBe(2);
    expect(metric(report,"inventory-elapsed")).toMatchObject({value:1440,eligible:2,verified:1});
    expect(metric(report,"customer-throughput").value).toBe(1);
    expect(metric(report,"customer-elapsed")).toMatchObject({value:2880,eligible:1,verified:1});
    expect(metric(report,"open").value).toBe(2);
    expect(metric(report,"open-vehicles").value).toBe(1);
  });
  it("uses distinct current stage and customer promise deadlines, without claiming missing histories are verified",()=>{
    const history={state:"ORIGINAL" as const,version:0,originalPromiseAt:exit.toISOString(),currentPromiseAt:exit.toISOString(),revisions:[]};
    const targetMiss=row({id:"target",origin:"INVENTORY_RECON",targetAt:exit});
    const promiseMiss=row({id:"promise",targetAt:d("2026-12-30"),customerPromiseHistory:history});
    const noHistory=row({id:"unknown",targetAt:d("2026-12-30")});
    const report=projectReconPerformance([targetMiss,promiseMiss,noHistory],[],from,to,now);
    expect(metric(report,"stage-target-overdue").details.map(d=>d.targetId)).toEqual(["target"]);
    expect(metric(report,"promise-overdue").details.map(d=>d.targetId)).toEqual(["promise"]);
    expect(metric(report,"open-stage-unrecorded").value).toBe(3);
  });
  it("keeps unknown readiness in the eligible denominator and excludes reserved and closed cycles",()=>{
    const ready=unit({lifecycleStage:"FRONTLINE_READY",operatingState:"ACTIVE",workflowStage:"POST_RELEASE_VERIFICATION",workflowState:"COMPLETED"});
    const unknown=unit({...ready,id:"unknown",events:[]});
    const blocked=unit({...ready,id:"blocked",operatingState:"BLOCKED"});
    const reserved=unit({...ready,id:"reserved",lifecycleStage:"RESERVED_DEAL_PENDING"});
    const closed=unit({...ready,id:"closed",closedAt:d("2026-12-05")});
    const report=projectReconPerformance([], [ready,ready,unknown,blocked,reserved,closed],from,to,now);
    const result=metric(report,"frontline-readiness");
    expect(result).toMatchObject({value:100/3,eligible:3,verified:2,numerator:1,denominator:3});
    expect(result.details.map(d=>[d.targetId,d.value])).toEqual([["unit1",1],["unknown",null],["blocked",0]]);
    const suspended=unit({...ready,id:"suspended",workflowStage:"HOLD",workflowState:"SUSPENDED",events:[...ready.events,{version:3,commandType:"SUSPEND",toStage:"HOLD",toState:"SUSPENDED",occurredAt:d("2026-12-04"),snapshot:{}}]});
    expect(metric(projectReconPerformance([], [suspended],from,to,now),"frontline-readiness").value).toBe(0);
  });
  it("keeps recorded incurred cost and estimate ledgers separate and never treats missing, conflicting or unauthorized data as zero",()=>{
    const cost={id:"cost1",status:"INCURRED",currency:"USD",amountCents:25000,observedAt:exit,incurredAt:exit,recoveredAt:null,reference:"invoice 1"};
    const good=unit({costEntries:[cost,{...cost,id:"cost2",status:"ESTIMATED",amountCents:90000,incurredAt:null,reference:"estimate 1"},{...cost,id:"void",status:"VOID",amountCents:50000}]});
    const missing=unit({id:"missing",costEntries:[]}),restricted=unit({id:"restricted"});
    const invalid=unit({id:"invalid",costEntries:[cost,{...cost,id:"duplicate"}]});
    const report=projectReconPerformance([], [good,missing,restricted,invalid],from,to,now);
    expect(metric(report,"recon-incurred-cost")).toMatchObject({value:25000,unit:"USD_CENTS",eligible:3,verified:1});
    expect(metric(report,"recon-estimated-cost")).toMatchObject({value:90000,eligible:3,verified:1});
    expect(metric(report,"recon-incurred-cost").details.map(d=>d.value)).toEqual([25000,null,null]);
  });
  it("drills into vendor turnaround only when return evidence verifies custody",()=>{
    const assignment={vendorId:"v",vendorName:"Vendor",sentAt:open,returnedAt:exit,status:"RETURNED",events:[{toStatus:"RETURNED",occurredAt:exit}]};
    const report=projectReconPerformance([row({vendors:[{...assignment,id:"good"},{...assignment,id:"unknown",events:[]} ]})],[],from,to,now);
    expect(metric(report,"vendor-duration-v")).toMatchObject({value:2880,eligible:2,verified:1});
    expect(metric(report,"vendor-duration-v").details.map(d=>d.value)).toEqual([2880,null]);
  });
});
describe("Current stage reporting clocks",()=>{
  it("separates staffed versus elapsed stage snapshots and counts configured advisory exceptions",()=>{
    const fromStage=new Date("2026-12-22T15:00:00Z"),asOf=new Date("2026-12-23T20:00:00Z"),target=new Date("2026-12-23T22:00:00Z");
    const valid=row({id:"valid",lifecycle:{id:"life",scopeVersion:1,stage:"DIAGNOSIS",operatingState:"ACTIVE",stageStartedAt:fromStage,targetAt:target,events:[]}});
    const unknown=row({id:"unknown"});
    const report=projectReconPerformance([valid,unknown],[],from,to,asOf,new Map(),new Map([["a",normalizeReconSettings({})]]));
    expect(metric(report,"open-stage-calendar-age")).toMatchObject({value:1740,eligible:2,verified:1});
    expect(metric(report,"open-stage-business-age")).toMatchObject({value:840,eligible:2,verified:1});
    expect(metric(report,"stalled").value).toBe(1);
    expect(metric(report,"at-risk").value).toBe(1);
    const disabled=projectReconPerformance([valid],[],from,to,asOf,new Map(),new Map([["a",normalizeReconSettings({stallBusinessMinutes:null})]]));
    expect(metric(disabled,"stalled").value).toBe(0);
  });
});
