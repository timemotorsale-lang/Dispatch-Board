import { revisedPromiseAtCompletion, type CustomerPromiseHistory } from "@/server/repair-order/customer-promise";
import {hashEnterpriseCommand} from "@/server/enterprise-command/domain";
import {SHOP_RECON_STAGES,type ShopReconStageCode} from "@/server/shop-recon/foundation";
import {RECON_AGE_BANDS,reconAgeBand,type ReconAgeBand} from "./projection";
import {assessReconStagePolicy,createOperationalCalendar,deriveOperationalClocks,lifecycleActivity,unionOperationalSpans,type LifecycleClockEvent,type OperationalSpan} from "./operations-intelligence";

import {DEFAULT_RECON_SETTINGS,type ReconSettings} from "./settings";

const minute=60_000,day=1440*minute;
const valid=(d:Date|null|undefined):d is Date=>d instanceof Date&&Number.isFinite(+d);
const between=(at:Date|null|undefined,start:Date,end:Date):at is Date=>valid(at)&&at>=start&&at<=end;
const inPeriod=(at:Date|null|undefined,start:Date,end:Date):at is Date=>valid(at)&&at>=start&&at<end;
const elapsed=(start:Date|null|undefined,end:Date|null|undefined)=>valid(start)&&valid(end)&&start<=end?(+end-+start)/minute:null;
const obj=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
const parse=(v:unknown)=>typeof v==="string"&&Number.isFinite(Date.parse(v))?new Date(v):null;
const minutesOf=(spans:OperationalSpan[])=>unionOperationalSpans(spans).reduce((sum,s)=>sum+(+s.end-+s.start)/minute,0);
export type PerformanceTrack="RAPID"|"FULL"|"UNCLASSIFIED"|"CUSTOMER_REPAIR";
export const PERFORMANCE_TRACKS=[["RAPID","Rapid Recon"],["FULL","Full Recon"],["UNCLASSIFIED","Unclassified"]] as const;
export type TrackEvidence={track:string;assessedAt:Date;scopeVersion:number|null;assessment:unknown;evidenceFingerprint:string};
type Lifecycle={id:string;scopeVersion:number;stage:string;operatingState:string;stageStartedAt:Date;targetAt?:Date;events:LifecycleClockEvent[]};
type Inspection={id:string;version:number;disposition:string;inspectedAt:Date};
type LaborClock={technicianUserId:string;state:string;startedAt:Date|null;finishedAt:Date|null;accumulatedMinutes:number};
type LaborEvent={technicianUserId:string;eventType:string;occurredAt:Date;correctionMinutes:number|null};
type Job={id:string;jobNumber:string;status:string;laborGuideMinutes:number;qcPassedAt:Date|null;inspections:Inspection[];clocks:LaborClock[];events:LaborEvent[]};
export type PerformanceOrder={id:string;reference:string;label:string;locationId:string;location:string;origin:string;stage:string;operatingState:string;openedAt:Date;closedAt:Date|null;promisedAt:Date|null;stageStartedAt?:Date;vehicleId?:string;arrivedAt?:Date|null;targetAt?:Date;originalPromise?:{at:Date;recordedAt:Date}|null;customerPromiseHistory?:CustomerPromiseHistory;approvalIdentityVerified?:boolean;
  track:TrackEvidence|null;lifecycle:Lifecycle|null;closure:{type:string;resultingStage:string;keysVerified:boolean;occurredAt:Date}|null;
  jobs:Job[];estimates:Array<{id:string;presentedAt:Date;version?:number;status?:string;createdAt?:Date;expiresAt?:Date;associationConflict?:boolean;decisions:Array<{disposition:string;decidedAt:Date;createdAt?:Date}>}>;
  vendors:Array<{id:string;vendorId?:string|null;vendorName?:string;sentAt:Date|null;returnedAt:Date|null;status:string;expectedReturnAt?:Date|null;events:Array<{toStatus:string;occurredAt:Date}>}>;
  milestones:Array<{kind:string;status:string;scopeVersion:number;startedAt:Date|null;finishedAt:Date|null;evidenceReferences:unknown}>;
  comebackCases:Array<{id:string;caseNumber:string;originalRepairJobId:string;reportedAt:Date}>;
};
type ReconCostEvidence={id:string;status:string;currency:string;amountCents:number;observedAt:Date;incurredAt:Date|null;recoveredAt:Date|null;reference:string|null};
export type PerformanceUnit={id:string;reference:string;label:string;locationId:string;location:string;acquiredAt:Date;closedAt:Date|null; lifecycleStage?:string;operatingState?:string;workflowStage?:string;workflowState?:string;costEntries?:ReconCostEvidence[];
  events:Array<{version:number;commandType:string;toStage:string;toState:string;occurredAt:Date;snapshot:unknown}>;
  orders:Array<{openedAt:Date;track:TrackEvidence|null;lifecycleScopeVersion:number|null}>;
};
export type PerformanceDetail={id:string;targetId:string;kind:"ORDER"|"INVENTORY";reference:string;label:string;location:string;track:PerformanceTrack;when:string|null;value:number|null;note:string;weight?:number};
export type PerformanceMetric={key:string;label:string;unit:"COUNT"|"MINUTES"|"RATE"|"USD_CENTS";value:number|null;eligible:number;verified:number;recordCount:number;description:string;details:PerformanceDetail[];numerator?:number;denominator?:number;previous?:number|null;previousVerified?:number;previousEligible?:number;comparisonKey?:string;isPrior?:boolean};
const orderDetail=(row:PerformanceOrder,value:number|null,note:string,at:Date|null,key?:string):PerformanceDetail=>({id:key??row.id,targetId:row.id,kind:"ORDER",reference:row.reference,label:row.label,location:row.location,track:trackAt(row.track,row.lifecycle?.scopeVersion??null,at??row.openedAt,row.origin),when:valid(at)?at.toISOString():null,value,note});
function metric(key:string,label:string,unit:PerformanceMetric["unit"],details:PerformanceDetail[],description:string,aggregation:"count"|"median"|"mean"|"sum"|"rate"|"weighted"|"slowest"|"known-population-rate"="median"):PerformanceMetric {
  const known=details.filter(d=>d.value!==null&&Number.isFinite(d.value)&&d.value>=0).sort((a,b)=>a.value!-b.value!||a.id.localeCompare(b.id));
  const values=known.map(d=>d.value!), total=values.reduce((sum,v)=>sum+v,0),middle=Math.floor(values.length/2);
  const slowest=known.slice(Math.max(0,known.length-Math.ceil(known.length*.1))).reverse();
  const weights=known.reduce((sum,d)=>sum+(d.weight??0),0);
  let value:number|null=null;
  if(aggregation==="count")value=known.length;
  else if(aggregation==="known-population-rate"&&details.length&&known.length)value=100*total/details.length;
  else if(known.length)value=aggregation==="median"?(values.length%2?values[middle]:(values[middle-1]+values[middle])/2):aggregation==="sum"?total:aggregation==="mean"?total/known.length:aggregation==="rate"?100*total/known.length:aggregation==="weighted"?(weights>0?100*total/weights:null):slowest.reduce((sum,d)=>sum+d.value!,0)/slowest.length;
  const visible=aggregation==="slowest"?slowest:details;
  return {key,label,unit,value,eligible:details.length,verified:known.length,recordCount:visible.length,details:visible,description,...(aggregation==="rate"||aggregation==="known-population-rate"?{numerator:total,denominator:aggregation==="rate"?known.length:details.length}:{})};
}
/** Historical classification is the last recorded assessment, not a new inference. A
 * later scope/assessment cannot be retroactively applied to an earlier event. */
export function trackAt(track:TrackEvidence|null,scopeVersion:number|null,at:Date,origin="INVENTORY_RECON"):PerformanceTrack {
  if(origin==="CUSTOMER_REPAIR")return "CUSTOMER_REPAIR";
  if(!track||!valid(track.assessedAt)||track.assessedAt>at||scopeVersion===null||track.scopeVersion!==scopeVersion||!track.evidenceFingerprint.trim())return "UNCLASSIFIED";
  const assessment=obj(track.assessment),decision=obj(assessment.decision),basis=obj(assessment.basis);
  if(basis.scopeVersion!==scopeVersion||hashEnterpriseCommand(basis)!==track.evidenceFingerprint)return "UNCLASSIFIED";
  const systemEscalated=assessment.source==="SYSTEM"&&track.track==="FULL"&&between(parse(assessment.escalatedAt),track.assessedAt,at);
  if(decision.track!==track.track&&!systemEscalated)return "UNCLASSIFIED";
  return track.track==="RAPID"||track.track==="FULL"?track.track:"UNCLASSIFIED";
}
/** Do not count a ready/release-authorized vehicle as a completed shop exit. */
export function verifiedExit(row:PerformanceOrder,asOf:Date) {
  if(row.stage==="CANCELLED"||row.lifecycle?.operatingState==="CANCELLED")return null;
  const c=row.closure,l=row.lifecycle;
  const handover=row.stage==="CLOSED"&&row.operatingState==="CLOSED"&&row.closedAt&&c?.type==="CLOSED"&&c.resultingStage==="CLOSED"&&c.keysVerified&&+row.closedAt===+c.occurredAt&&between(c.occurredAt,row.openedAt,asOf)?c.occurredAt:null;
  if(handover)return {at:handover,customerHandover:row.origin==="CUSTOMER_REPAIR"};
  if(c?.type==="REOPENED"||l?.stage!=="VEHICLE_HANDOVER_SHOP_EXIT"||l.operatingState!=="CLOSED")return null;
  const events=l.events.filter(e=>(e.toStage==="VEHICLE_HANDOVER_SHOP_EXIT"||e.fromStage==="VEHICLE_HANDOVER_SHOP_EXIT")&&e.toOperatingState==="CLOSED"&&(e.eventType==="RELEASED"||e.eventType==="STAGE_COMPLETED"&&e.fromStage==="VEHICLE_HANDOVER_SHOP_EXIT")&&between(e.occurredAt,row.openedAt,asOf));
  const last=events.sort((a,b)=>b.sequence-a.sequence)[0];
  return last?{at:last.occurredAt,customerHandover:false}:null;
}
export function verifiedFrontline(unit:PerformanceUnit,asOf:Date):Date|null {
  if(!valid(unit.acquiredAt)||unit.acquiredAt>asOf||unit.closedAt&&!between(unit.closedAt,unit.acquiredAt,asOf)||unit.events.length>500)return null;
  const events=[...unit.events].sort((a,b)=>a.version-b.version);
  if(events.some((e,i)=>e.version!==i+1||!valid(e.occurredAt)||e.occurredAt>asOf||(i>0&&e.occurredAt<events[i-1].occurredAt)))return null;
  let authorized:Date|null=null;
  for(const e of events){
    const snapshot=obj(e.snapshot);
    if(e.commandType==="AUTHORIZE_RELEASE"&&e.toStage==="FRONTLINE_READY"){
      const at=parse(snapshot.authorizedAt);authorized=between(at,unit.acquiredAt,e.occurredAt)?at:null;
    }else if(e.commandType==="POST_RELEASE_VERIFY"){
      const observed=parse(snapshot.observedAt);
      if(authorized&&e.toStage==="POST_RELEASE_VERIFICATION"&&e.toState==="COMPLETED"&&snapshot.physicalAvailable===true&&snapshot.internalAvailable===true&&snapshot.digitalAvailable===true&&between(observed,authorized,e.occurredAt)&&between(observed,unit.acquiredAt,unit.closedAt??asOf))return observed;
    }else if(["SUSPEND","CANCEL","CLOSE_REVERSED"].includes(e.commandType))authorized=null;
  }
  return null;
}
function inventoryTrack(unit:PerformanceUnit,anchor:Date):PerformanceTrack {
  const tracks=new Set(unit.orders.filter(o=>between(o.openedAt,unit.acquiredAt,anchor)).map(o=>trackAt(o.track,o.lifecycleScopeVersion,anchor)));
  return tracks.size===1?[...tracks][0]:"UNCLASSIFIED";
}
const stages=new Map<string,number>(SHOP_RECON_STAGES.map(s=>[s.code,s.order]));
const STAGE_BUCKETS=[
  ["intake","Intake",1,5],["inspection","Inspection & diagnosis",6,7],["approval","Approval & planning",8,9],["repair","Repair",10,13],["qc","QC & photos",14,14],["release","Release & handoff",15,16],
] as const;
/** Use the same continuity gate as board clocks; no inferred stage from today's status. */
export function historicalStageMinutes(row:PerformanceOrder,end:Date) {
  const l=row.lifecycle;
  if(!l||l.events.length>500)return null;
  const activity=lifecycleActivity({start:row.openedAt,end,events:l.events,currentStage:l.stage,currentState:l.operatingState});
  if(!activity.complete)return null;
  const totals=Object.fromEntries(STAGE_BUCKETS.map(([key])=>[key,0])) as Record<typeof STAGE_BUCKETS[number][0],number>;
  const events=[...l.events].filter(e=>e.occurredAt<=end).sort((a,b)=>a.sequence-b.sequence);
  let stage:string|null=null;
  for(const [i,event] of events.entries()){
    stage=event.toStage??stage;const position=stage?stages.get(stage):undefined,bucket=STAGE_BUCKETS.find(([, ,min,max])=>position!==undefined&&position>=min&&position<=max);
    const duration=elapsed(event.occurredAt,events[i+1]?.occurredAt??end);
    if(!bucket||duration===null)return null;
    totals[bucket[0]]+=duration;
  }
  return {totals,clocks:deriveOperationalClocks({start:row.openedAt,end,stageStart:null,calendar:null,activity})};
}
/** Actual presentation -> first customer/manager decision, not an inference that the
 * technician was idle throughout. Multiple revisions overlap only once. */
function recordedApprovalMinutes(row:PerformanceOrder,end:Date) {
  if(!row.estimates.length||row.estimates.length>200)return null;
  const spans:OperationalSpan[]=[];
  for(const e of row.estimates){
    if(!between(e.presentedAt,row.openedAt,end)||e.decisions.length>200)return null;
    const first=[...e.decisions].filter(d=>["ACCEPTED","PARTIAL","DECLINED","DEFERRED"].includes(d.disposition)&&between(d.decidedAt,e.presentedAt,end)).sort((a,b)=>+a.decidedAt-+b.decidedAt)[0];
    if(!first)return null;spans.push({start:e.presentedAt,end:first.decidedAt});
  }
  return minutesOf(spans);
}
/** One presented-quote RO per period (latest presented revision by period end).
 * The latest valid recorded decision on that exact revision is measured, not a
 * prior approval on superseded work or a later decision outside the cohort. */
function estimateApprovalOutcome(row:PerformanceOrder,start:Date,end:Date) {
  if(row.approvalIdentityVerified===false)return null;
  const candidates=row.estimates.filter(e=>e.status!=="DRAFT"&&inPeriod(e.presentedAt,start,end)&&(!valid(e.createdAt)||e.createdAt<end));
  if(!candidates.length)return null;
  const sorted=[...candidates].sort((a,b)=>+b.presentedAt-+a.presentedAt||(b.version??0)-(a.version??0));
  const selected=sorted[0],ambiguous=sorted.length>1&&+sorted[1].presentedAt===+selected.presentedAt&&sorted[1].version===selected.version;
  const note=`Estimate${selected.version!==undefined?` v${selected.version}`:""}`;
  const invalid=row.estimates.length>200||ambiguous||!valid(row.openedAt)||selected.presentedAt<row.openedAt||!valid(selected.createdAt)||!valid(selected.expiresAt)||selected.expiresAt<=selected.presentedAt||selected.associationConflict||!["PRESENTED","SUPERSEDED","EXPIRED"].includes(selected.status??"")||selected.decisions.length>200||selected.decisions.some(d=>!valid(d.decidedAt)||!valid(d.createdAt)||d.decidedAt<selected.presentedAt);
  if(invalid)return {at:selected.presentedAt,outcome:null,note:note+": decision evidence unavailable or conflicting"};
  const decisions=selected.decisions.filter(d=>d.decidedAt<end&&d.createdAt!<end).sort((a,b)=>+b.decidedAt-+a.decidedAt);
  const latest=decisions[0];
  if(!latest)return {at:selected.presentedAt,outcome:"NO_DECISION",note:note+": no recorded decision by period end (not a decline)"};
  if((["ACCEPTED","PARTIAL"].includes(latest.disposition)&&latest.decidedAt>selected.expiresAt!)||!["ACCEPTED","PARTIAL","DECLINED","DEFERRED","REVOKED","EXPIRED"].includes(latest.disposition)||decisions.some(d=>+d.decidedAt===+latest.decidedAt&&d.disposition!==latest.disposition))return {at:latest.decidedAt,outcome:null,note:note+": ambiguous or unknown recorded decision"};
  const label=({ACCEPTED:"fully approved",PARTIAL:"partially approved",DECLINED:"declined",DEFERRED:"deferred",REVOKED:"revoked",EXPIRED:"expired"} as Record<string,string>)[latest.disposition];
  return {at:latest.decidedAt,outcome:latest.disposition,note:note+": "+label+" as of period end"};
}
function recordedVendorMinutes(row:PerformanceOrder,end:Date){
  if(!row.vendors.length||row.vendors.length>200)return null;
  const spans:OperationalSpan[]=[];
  for(const v of row.vendors){
    if(!v.sentAt||v.events.length>200||!between(v.sentAt,row.openedAt,end)||!between(v.returnedAt,v.sentAt,end)||!v.events.some(e=>e.toStatus==="RETURNED"&&+e.occurredAt===+v.returnedAt!))return null;
    spans.push({start:v.sentAt,end:v.returnedAt});
  }
  return minutesOf(spans);
}
/** Finished clock + matching immutable labor events. Clock time is not elapsed shop time. */
export function verifiedJobLabor(job:Job,start:Date,end:Date):number|null {
  if(job.status!=="QC_PASSED"||!between(job.qcPassedAt,start,end)||!job.clocks.length||job.clocks.length>200||job.events.length>500)return null;
  const clockIds=new Set(job.clocks.map(c=>c.technicianUserId));
  if(clockIds.size!==job.clocks.length||job.events.some(e=>!clockIds.has(e.technicianUserId)||!between(e.occurredAt,start,job.qcPassedAt!)))return null;
  for(const c of job.clocks){
    const events=job.events.filter(e=>e.technicianUserId===c.technicianUserId).sort((a,b)=>+a.occurredAt-+b.occurredAt);
    if(c.state!=="FINISHED"||!between(c.startedAt,start,job.qcPassedAt)||!between(c.finishedAt,c.startedAt,job.qcPassedAt)||!Number.isSafeInteger(c.accumulatedMinutes)||c.accumulatedMinutes<0||!events.some(e=>e.eventType==="START"&&+e.occurredAt===+c.startedAt!)||!events.some(e=>e.eventType==="FINISH"&&+e.occurredAt===+c.finishedAt!))return null;
  }
  return job.clocks.reduce((sum,c)=>sum+c.accumulatedMinutes,0);
}
function t2lDetails(units:PerformanceUnit[],from:Date,to:Date,asOf:Date){
  return units.flatMap(unit=>{
    const at=verifiedFrontline(unit,asOf),known=at!==null&&+at>=+from&&+at<+to;
    // Coverage counts cycles acquired in the selected period and any older cycle
    // with verified frontline in the period. Earlier verified readiness is excluded.
    const candidate=unit.events.some(e=>e.commandType==="POST_RELEASE_VERIFY"&&inPeriod(e.occurredAt,from,to));
    if(!known&&(!candidate&&!inPeriod(unit.acquiredAt,from,to)||at&&at<from))return [];
    const anchor=known&&at?at:to;
    return [{id:unit.id,targetId:unit.id,kind:"INVENTORY" as const,reference:unit.reference,label:unit.label,location:unit.location,track:inventoryTrack(unit,anchor),when:(known&&at?at:unit.acquiredAt).toISOString(),value:known?elapsed(unit.acquiredAt,at):null,note:known?"Verified post-release availability":"Frontline verification unavailable for period"}];
  });
}
/** A past verified release gives time-to-line history, not proof of present readiness.
 * Current readiness needs a complete event chain ending at the matching current state. */
function currentFrontline(unit:PerformanceUnit,asOf:Date):{value:number|null;note:string} {
  if(!unit.lifecycleStage||!unit.operatingState)return {value:null,note:"Inventory lifecycle state unavailable"};
  if(unit.lifecycleStage!=="FRONTLINE_READY"||unit.operatingState!=="ACTIVE")return {value:0,note:"Current inventory stage/state not frontline ready"};
  const events=[...unit.events].sort((a,b)=>a.version-b.version);
  if(!events.length||events.length>500||events.some((e,i)=>e.version!==i+1||!valid(e.occurredAt)||e.occurredAt>asOf||(i>0&&e.occurredAt<events[i-1].occurredAt)))return {value:null,note:"Current frontline verification history incomplete"};
  const last=events.at(-1)!;
  if(last.toStage!==unit.workflowStage||last.toState!==unit.workflowState)return {value:null,note:"Workflow state does not match recorded history"};
  if(last.commandType!=="POST_RELEASE_VERIFY"||last.toStage!=="POST_RELEASE_VERIFICATION"||last.toState!=="COMPLETED")return {value:0,note:"Post-release availability has not been verified in current state"};
  const lastAuthorization=events.findLastIndex(e=>e.commandType==="AUTHORIZE_RELEASE"&&e.toStage==="FRONTLINE_READY");
  if(lastAuthorization<0)return {value:null,note:"Release authorization missing"};
  const subsequent=events.slice(lastAuthorization+1);
  if(subsequent.some(e=>["SUSPEND","REOPEN_FOR_CORRECTION","ESCALATE_FRONTLINE_OVERDUE","CANCEL","CLOSE_REVERSED"].includes(e.commandType)))return {value:null,note:"Release interrupted; current verification cannot be established"};
  const auth=parse(obj(events[lastAuthorization].snapshot).authorizedAt),observed=parse(obj(last.snapshot).observedAt),snapshot=obj(last.snapshot);
  if(!between(auth,unit.acquiredAt,events[lastAuthorization].occurredAt)||!between(observed,auth,last.occurredAt)||snapshot.physicalAvailable!==true||snapshot.internalAvailable!==true||snapshot.digitalAvailable!==true)return {value:null,note:"Missing authorization or availability verification evidence"};
  return {value:1,note:"Current active frontline stage and verified physical, internal and digital availability"};
}
function inventoryDetail(unit:PerformanceUnit,value:number|null,note:string,at:Date):PerformanceDetail {
  return {id:unit.id,targetId:unit.id,kind:"INVENTORY",reference:unit.reference,label:unit.label,location:unit.location,track:inventoryTrack(unit,at),when:valid(at)?at.toISOString():null,value,note};
}
function currentReconCost(unit:PerformanceUnit,status:"INCURRED"|"ESTIMATED",now:Date) {
  const active=(unit.costEntries??[]).filter(c=>!["VOID","REVERSED"].includes(c.status)),costs=active.filter(c=>c.status===status);
  const refs=active.map(c=>c.reference?.trim().toLowerCase());
  if(!costs.length||active.some(c=>!["INCURRED","ESTIMATED"].includes(c.status))||refs.some((r,i)=>!!r&&refs.indexOf(r)!==i))return {value:null,note:"No qualifying records or conflicting recon ledger entries"};
  if(costs.some(c=>c.currency!=="USD"||!Number.isSafeInteger(c.amountCents)||c.amountCents<=0||!c.reference?.trim()||!between(c.observedAt,unit.acquiredAt,now)||c.recoveredAt!==null||(status==="INCURRED"&&!between(c.incurredAt,unit.acquiredAt,now))))return {value:null,note:"Invalid or incomplete recorded recon cost evidence"};
  const sum=costs.reduce((n,c)=>n+c.amountCents,0);
  return Number.isSafeInteger(sum)?{value:sum,note:status==="INCURRED"?"Recorded incurred recon ledger only; may not include all actual labor, parts and vendor expenses":"Recorded estimate ledger only; not a commitment or incurred expense"}:{value:null,note:"Cost total unavailable"};
}
export function projectReconPerformance(orders:PerformanceOrder[],units:PerformanceUnit[],from:Date,to:Date,now:Date,technicianNames:ReadonlyMap<string,string>=new Map(),settingsByLocation:ReadonlyMap<string,ReconSettings>=new Map()) {
  const baselineFrom=new Date(+from-(+to-+from));
  const distinctOrders=[...new Map(orders.map(r=>[r.id,r])).values()],distinctUnits=[...new Map(units.map(r=>[r.id,r])).values()];
  const exits=distinctOrders.flatMap(r=>{const exit=verifiedExit(r,now);return exit?[{r,exit}]:[];});
  const completed=exits.filter(({exit})=>inPeriod(exit.at,from,to));
  const prior=exits.filter(({exit})=>inPeriod(exit.at,baselineFrom,from));
  const closedIds=new Set(exits.map(({r})=>r.id));
  const reopened=(r:PerformanceOrder)=>!r.closedAt&&r.stage==="HANDOFF"&&r.operatingState==="ACTIVE"&&r.closure?.type==="REOPENED"&&r.closure.resultingStage==="HANDOFF"&&(!r.lifecycle||r.lifecycle.operatingState==="CLOSED");
  const open=distinctOrders.filter(r=>!r.closedAt&&!closedIds.has(r.id)&&r.stage!=="CANCELLED"&&r.operatingState!=="CLOSED"&&(reopened(r)||!(["CANCELLED","CLOSED"].includes(r.lifecycle?.operatingState??""))));
  const unknownClosed=distinctOrders.filter(r=>!closedIds.has(r.id)&&r.stage!=="CANCELLED"&&r.lifecycle?.operatingState!=="CANCELLED"&&inPeriod(r.closedAt,from,to));
  const exitDetails=(cohort:typeof completed)=>cohort.map(({r,exit})=>orderDetail(r,1,exit.customerHandover?"Verified customer handover":"Verified shop exit",exit.at));
  const durationDetails=(cohort:typeof completed)=>cohort.map(({r,exit})=>orderDetail(r,elapsed(r.openedAt,exit.at),"RO open to verified exit",exit.at));
  const prevCount=metric("prev-count","Prior completions","COUNT",exitDetails(prior),"","count");
  const prevTurn=metric("prev-turn","Prior turnaround","MINUTES",durationDetails(prior),"");
  const priorMetrics:PerformanceMetric[]=[];
  // Preserve the actual equal-length comparison cohort, so the numbers shown
  // beside current results can be investigated without recomputing a different period.
  const baseline=(current:PerformanceMetric,previous:PerformanceMetric):PerformanceMetric=>{
    const comparisonKey=`prior-${current.key}`;
    priorMetrics.push({...previous,key:comparisonKey,label:`Prior period: ${current.label}`,description:current.description,comparisonKey:current.key,isPrior:true});
    return {...current,previous:previous.value,previousVerified:previous.verified,previousEligible:previous.eligible,comparisonKey};
  };
  const metrics:PerformanceMetric[]=[
    metric("open","Open ROs now","COUNT",open.map(r=>orderDetail(r,1,"Currently open",now)),"Current open workload, not historical snapshot.","count"),
    baseline(metric("completed","Completed shop exits","COUNT",exitDetails(completed),"Verified exit in this period; re-opened ROs excluded.","count"),prevCount),
    baseline(metric("turnaround","Median shop turnaround","MINUTES",durationDetails(completed),"Elapsed time from RO creation to verified exit."),prevTurn),
    metric("unverified-closure","Unverified closures","COUNT",unknownClosed.map(r=>orderDetail(r,1,"No qualifying handover/exit event",r.closedAt)),"Recorded closures without verified exit, excluded from completion totals.","count"),
  ];
  const byOrigin=(cohort:typeof completed,origin:string)=>cohort.filter(({r})=>r.origin===origin);
  const arrivalDuration=(cohort:typeof completed)=>cohort.map(({r,exit})=>{
    const minutes=elapsed(r.arrivedAt,exit.at);
    return orderDetail(r,minutes,minutes===null?"Actual service arrival unavailable":"Recorded service arrival to verified completion",exit.at);
  });
  const productionMetrics:PerformanceMetric[]=[];
  for(const [key,label,origin] of [["inventory","Inventory recon","INVENTORY_RECON"],["customer","Customer repair","CUSTOMER_REPAIR"]] as const){
    const current=byOrigin(completed,origin),previous=byOrigin(prior,origin);
    productionMetrics.push(baseline(metric(key+"-throughput",label+" exits","COUNT",exitDetails(current),"Verified shop exit by repair-order type within period.","count"),metric("prior-"+key,"Prior exits","COUNT",exitDetails(previous),"","count")));
    const measure=origin==="CUSTOMER_REPAIR"?current.filter(({exit})=>exit.customerHandover):current;
    const priorMeasure=origin==="CUSTOMER_REPAIR"?previous.filter(({exit})=>exit.customerHandover):previous;
    productionMetrics.push(baseline(metric(key+"-elapsed",origin==="INVENTORY_RECON"?"Days in recon (RO level)":"Customer repair turnaround","MINUTES",arrivalDuration(measure),"Median actual service arrival to "+(origin==="CUSTOMER_REPAIR"?"verified customer handover":"verified shop exit")+"; elapsed calendar time, distinct ROs."),metric("prior-"+key,"Prior elapsed","MINUTES",arrivalDuration(priorMeasure),"")));
  }
  const approvalMetrics:PerformanceMetric[]=[];
  for(const [key,label,origin] of [["inventory","Inventory","INVENTORY_RECON"],["customer","Customer shop","CUSTOMER_REPAIR"]] as const) {
    const details=(start:Date,end:Date,qualifying:string[])=>distinctOrders.flatMap(r=>{
      if(r.origin!==origin)return [];
      const evidence=estimateApprovalOutcome(r,start,end);
      return evidence?[orderDetail(r,evidence.outcome===null?null:Number(qualifying.includes(evidence.outcome)),evidence.note,evidence.at)]:[];
    });
    for(const [metricKey,metricLabel,qualifying] of [["approval-any","Any estimate approval",["ACCEPTED","PARTIAL"]],["approval-full","Full estimate approval",["ACCEPTED"]],["approval-partial","Partial estimate approval",["PARTIAL"]]] as const) {
      const description=`${label}: ${metricLabel.toLowerCase()} recorded by period end / ROs with an eligible presented estimate and non-conflicting evidence in the period. One latest presented revision recorded by period end per RO; late-entered decisions are excluded from that period. Pending/no-decision, deferred, declined, expired and revoked are not approvals. Drafts, mismatched identity and conflicting evidence excluded from the denominator; not billed revenue or authorization for work.`;
      approvalMetrics.push(baseline(metric(`${key}-${metricKey}`,`${label}: ${metricLabel}`,"RATE",details(from,to,[...qualifying]),description,"rate"),metric("prior",metricLabel,"RATE",details(baselineFrom,from,[...qualifying]),"","rate")));
    }
  }
  const byVehicle=new Map<string,PerformanceOrder>();
  for(const r of open)if(r.vehicleId&&!byVehicle.has(r.vehicleId))byVehicle.set(r.vehicleId,r);
  productionMetrics.push(metric("open-vehicles","Distinct open vehicles","COUNT",[...byVehicle].map(([id,r])=>orderDetail(r,1,"One representative open RO; canonical vehicle ID deduplicated",now,id)),"Unique canonical vehicle IDs represented in current open ROs. Missing vehicle IDs excluded.","count"));
  const stageBottlenecks=STAGE_BUCKETS.map(([key,label,min,max])=>{
    const list=open.filter(r=>!reopened(r)&&r.lifecycle&&stages.has(r.lifecycle.stage)&&stages.get(r.lifecycle.stage)!>=min&&stages.get(r.lifecycle.stage)!<=max);
    return metric("open-stage-"+key,label,"COUNT",list.map(r=>orderDetail(r,1,"Current canonical stage",now)),"Currently open repair orders in this canonical stage group.","count");
  });
  stageBottlenecks.push(metric("open-stage-unrecorded","Stage not verified","COUNT",open.filter(r=>reopened(r)||!r.lifecycle||!stages.has(r.lifecycle.stage)).map(r=>orderDetail(r,1,"Canonical stage unavailable",now)),"Open ROs without a current canonical stage.","count"));
  const currentTarget=(r:PerformanceOrder)=>reopened(r)?r.targetAt:r.lifecycle?.targetAt??r.targetAt;
  const stageLate=open.filter(r=>valid(currentTarget(r))&&currentTarget(r)!<now);
  const lateMetric=metric("stage-target-overdue","Internal target overdue","COUNT",stageLate.map(r=>orderDetail(r,1,"Recorded internal repair target passed",currentTarget(r)!)),"Current open ROs with an overdue internal target; not customer promise.","count");
  const currentPromise=(r:PerformanceOrder)=>r.customerPromiseHistory?r.customerPromiseHistory.state==="UNAVAILABLE"?null:parse(r.customerPromiseHistory.currentPromiseAt):null;
  const latePromises=open.filter(r=>r.origin==="CUSTOMER_REPAIR"&&valid(currentPromise(r))&&currentPromise(r)!<now);
  const promiseMetric=metric("promise-overdue","Customer promise overdue","COUNT",latePromises.map(r=>orderDetail(r,1,"Verified current customer commitment passed",currentPromise(r))),"Current open customer ROs with a verified current commitment past due; unavailable commitment histories excluded.","count");
  productionMetrics.push(lateMetric,promiseMetric);
  // Use today’s governed store-calendar rules only for the live aging snapshot.
  // Historical stage/turnaround measurements stay elapsed, without inventing
  // effective-dated schedules for prior periods.
  const calendars=new Map<string,ReturnType<typeof createOperationalCalendar>>();
  const agingPolicies=open.map(r=>{
    const settings=settingsByLocation.get(r.locationId)??DEFAULT_RECON_SETTINGS;
    let calendar=calendars.get(r.locationId);
    if(!calendar){calendar=createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays});calendars.set(r.locationId,calendar);}
    const start=reopened(r)?r.stageStartedAt??null:r.lifecycle?.stageStartedAt??null;
    const policy=assessReconStagePolicy({stage:r.lifecycle?.stage??r.stage,stageStart:start,targetAt:currentTarget(r)??null,now,events:reopened(r)?[]:r.lifecycle?.events??[],calendar,stageClock:settings.stageClock,stallBusinessMinutes:settings.stallBusinessMinutes,atRiskPercent:settings.atRiskPercent});
    const minutes=elapsed(start,now);
    return {r,policy,minutes,businessMinutes:minutes===null||!start?null:calendar.minutes(start,now)};
  });
  productionMetrics.push(
    metric("open-stage-calendar-age","Median current stage (calendar)","MINUTES",agingPolicies.map(({r,minutes})=>orderDetail(r,minutes,minutes===null?"Canonical stage start unavailable":"Calendar elapsed since canonical stage entry",now)),"Current open ROs; elapsed calendar minutes since canonical stage entry."),
    metric("open-stage-business-age","Median current stage (business)","MINUTES",agingPolicies.map(({r,businessMinutes})=>orderDetail(r,businessMinutes,businessMinutes===null?"Canonical stage start unavailable":"Staffed minutes under current store schedule",now)),"Current open ROs; staffed minutes under current configured store calendar and holidays, not historical policy."),
    metric("stalled","Stalled work now","COUNT",agingPolicies.filter(({policy})=>policy.stalled).map(({r,policy})=>orderDetail(r,1,`No recorded canonical stage progress for ${policy.stallMinutes} staffed min (threshold ${policy.stallThresholdMinutes}); advisory`,policy.lastProgressAt?new Date(policy.lastProgressAt):null)),"Current ROs meeting their store's configured staffed no-progress threshold. Missing stage entry and disabled thresholds excluded; not a repair blocker.","count"),
    metric("at-risk","Internal target at risk","COUNT",agingPolicies.filter(({policy})=>policy.atRisk).map(({r})=>orderDetail(r,1,"Configured target fraction reached; actual internal deadline not yet passed",currentTarget(r)??null)),"Current ROs at or above their store's configured at-risk fraction using the selected stage clock, before the recorded deadline. Missing stage start/target and elapsed deadlines excluded.","count"),
  );

  const eligibleReadiness=distinctUnits.filter(u=>!u.closedAt&&valid(u.acquiredAt)&&u.acquiredAt<=now&&!!u.lifecycleStage&&!["RESERVED_DEAL_PENDING","SOLD","DELIVERED","WHOLESALED_OR_OTHER_DISPOSITION"].includes(u.lifecycleStage));
  const readiness=metric("frontline-readiness","Verified frontline readiness","RATE",eligibleReadiness.map(u=>{const evidence=currentFrontline(u,now);return inventoryDetail(u,evidence.value,evidence.note,now);}),"Verified ready open retail inventory cycles / all open retail inventory cycles, excluding reserved and disposition stages. Unknown verification remains in denominator; 90% is the TMS operational target.","known-population-rate");
  const costCohort=distinctUnits.filter(u=>u.costEntries!==undefined&&inPeriod(u.acquiredAt,from,to));
  const inventoryMetrics=[readiness,...([["incurred","INCURRED"],["estimated","ESTIMATED"]] as const).map(([key,status])=>metric("recon-"+key+"-cost",status==="INCURRED"?"Recorded incurred recon cost / unit":"Recorded recon estimates / unit","USD_CENTS",costCohort.map(u=>{const cost=currentReconCost(u,status,now);return inventoryDetail(u,cost.value,cost.note,u.acquiredAt);}),"Mean "+(status==="INCURRED"?"incurred":"estimated")+" USD recon ledger amount among inventory cycles acquired in the selected period with qualifying evidence; current records as of now, not a historical snapshot. Missing ledger is unavailable, never zero. Estimates and incurred amounts are separate.","mean"))];
  const aging=RECON_AGE_BANDS.map(([key,label])=>metric(`age-${key}`,label,"COUNT",open.filter(r=>reconAgeBand(r.openedAt,now)===key).map(r=>orderDetail(r,1,`Open since ${valid(r.openedAt)?r.openedAt.toISOString().slice(0,10):"unknown"}`,now)),"Current Chicago calendar-date age.","count"));
  const t2l=t2lDetails(distinctUnits,from,to,now),prevT2l=t2lDetails(distinctUnits,baselineFrom,from,now);
  const t2lMetrics=PERFORMANCE_TRACKS.flatMap(([track,label])=>{
    const list=t2l.filter(d=>d.track===track),previous=prevT2l.filter(d=>d.track===track);
    return [baseline(metric(`t2l-${track}`,`${label}: median T2L`,"MINUTES",list,"Verified acquisition to first verified frontline availability; one unit per acquisition cycle."),metric("prev-t2l","Prior T2L","MINUTES",previous,"")),metric(`slowest-${track}`,`${label}: slowest 10% mean`,"MINUTES",list,"Mean of the slowest 10% of verified records, rounded up to at least one; drilldown lists only that decile.","slowest")];
  });
  const completedClock=completed.map(({r,exit})=>({r,exit,history:historicalStageMinutes(r,exit.at)}));
  const priorClock=prior.map(({r,exit})=>({r,exit,history:historicalStageMinutes(r,exit.at)}));
  const stageDetails=(cohort:typeof completedClock,key:typeof STAGE_BUCKETS[number][0])=>cohort.map(({r,exit,history})=>orderDetail(r,history?.totals[key]??null,history?"Contiguous canonical stage history":"Stage timeline incomplete",exit.at));
  const stageMetrics=STAGE_BUCKETS.map(([key,label])=>baseline(metric(`stage-${key}`,label,"MINUTES",stageDetails(completedClock,key),"Median elapsed time in canonical stages; complete histories only."),metric("prior-stage",label,"MINUTES",stageDetails(priorClock,key),"")));
  const checkIn=(cohort:typeof completedClock)=>cohort.map(({r,exit,history})=>orderDetail(r,history?history.totals.intake+history.totals.inspection:null,history?"Combined intake, inspection and diagnosis for Check-in column":"Stage timeline incomplete",exit.at));
  const checkInMetric=baseline(metric("column-check-in","Check-in (combined)","MINUTES",checkIn(completedClock),"Canonical stages 1â€“7, projected to Check-in; sum per RO before calculating median."),metric("prior-check-in","Check-in","MINUTES",checkIn(priorClock),""));
  // Parallel milestones are overlays, never subtract them from canonical elapsed time.
  const milestoneMetrics=["COSMETIC","DETAIL"].map(kind=>metric(`milestone-${kind}`,kind==="COSMETIC"?"Cosmetic activity":"Detail activity","MINUTES",completed.map(({r,exit})=>{
    const m=r.milestones.find(m=>m.kind===kind),evidence=Array.isArray(m?.evidenceReferences)&&m.evidenceReferences.some(s=>typeof s==="string"&&s.startsWith("EVIDENCE_LINK:"));
    const measured=m?.status==="DONE"&&m.scopeVersion===r.lifecycle?.scopeVersion&&evidence&&between(m.startedAt,r.openedAt,exit.at)&&between(m.finishedAt,m.startedAt,exit.at)?elapsed(m.startedAt,m.finishedAt):null;
    return orderDetail(r,measured,measured===null?"No verified completed current-scope milestone":"Verified parallel milestone (elapsed)",exit.at);
  }),"Parallel elapsed time, not additive with primary-stage duration."));
  const waitMetrics=[
    metric("approval-response","Approval response","MINUTES",completed.map(({r,exit})=>{const v=recordedApprovalMinutes(r,exit.at);return orderDetail(r,v,v===null?"Presentation/decision history incomplete":"Presented to first recorded decision (union of revisions)",exit.at);}),"Median recorded response interval; not proof of idle time."),
    metric("parts-wait","Parts wait","MINUTES",completedClock.map(({r,exit,history})=>orderDetail(r,history?.clocks.partsWaitMinutes??null,history?.clocks.partsWaitMinutes==null?"Parts-wait history incomplete":"Typed canonical parts-wait intervals",exit.at)),"Median elapsed typed parts-wait; generic blocked states excluded."),
    metric("vendor-wait","Vendor custody","MINUTES",completed.map(({r,exit})=>{const v=recordedVendorMinutes(r,exit.at);return orderDetail(r,v,v===null?"Vendor return evidence unavailable":"Recorded sent-to-return interval (union)",exit.at);}),"Median documented vendor interval; not proof of idle time."),
    metric("combined-delay","Waiting / paused time","MINUTES",completedClock.map(({r,exit,history})=>orderDetail(r,history?.clocks.combinedDelayMinutes??null,history?.clocks.combinedDelayMinutes==null?"Delay history incomplete":"Canonical union of wait and paused intervals",exit.at)),"Median recorded combined delay, including unclassified waiting and paused time. Same elapsed timeline as active operational time."),
    metric("active-time","Active operational time","MINUTES",completedClock.map(({r,exit,history})=>orderDetail(r,history?.clocks.activeOperationalMinutes??null,history?.clocks.activeOperationalMinutes==null?"Activity history incomplete":"Canonical active/rework intervals",exit.at)),"Median elapsed active operational state; not clocked technician labor."),
  ];
  const qcDetails:PerformanceDetail[]=[],reworkDetails:PerformanceDetail[]=[],laborDetails:PerformanceDetail[]=[],efficiencyDetails:PerformanceDetail[]=[],comebacks:PerformanceDetail[]=[];
  const individual=new Map<string,{labor:PerformanceDetail[];efficiency:PerformanceDetail[]}>();
  for(const r of distinctOrders){
    for(const j of r.jobs){
      const first=[...j.inspections].sort((a,b)=>a.version-b.version)[0],qualifying=j.inspections.filter(i=>inPeriod(i.inspectedAt,from,to));
      if(first&&first.version===1&&inPeriod(first.inspectedAt,from,to))qcDetails.push(orderDetail(r,["PASSED","FAILED"].includes(first.disposition)?Number(first.disposition==="PASSED"):null,`${j.jobNumber}: ${first.disposition.toLowerCase()} on first inspection`,first.inspectedAt,j.id));
      else if(first&&first.version!==1&&qualifying.length)qcDetails.push(orderDetail(r,null,`${j.jobNumber}: first inspection unavailable`,qualifying[0].inspectedAt,j.id));
      const failed=qualifying.find(i=>i.disposition==="FAILED");if(failed)reworkDetails.push(orderDetail(r,1,`${j.jobNumber}: recorded QC failure`,failed.inspectedAt,j.id));
      if(inPeriod(j.qcPassedAt,from,to)){
        const actual=verifiedJobLabor(j,r.openedAt,to),guide=Number.isSafeInteger(j.laborGuideMinutes)&&j.laborGuideMinutes>0?j.laborGuideMinutes:null;
        laborDetails.push(orderDetail(r,actual,`${j.jobNumber}: ${actual===null?"completed clock evidence unavailable":"verified finished labor clocks"}`,j.qcPassedAt,j.id));
        efficiencyDetails.push({...orderDetail(r,actual!==null&&actual>0?guide:null,`${j.jobNumber}: guide / ${actual===null?"unavailable":`${actual} actual min`}`,j.qcPassedAt,j.id),weight:actual??undefined});
        // Do not allocate the same guide minutes to several technicians. Shared jobs
        // contribute recorded clock time to each technician, not an individual guide ratio.
        for(const tech of new Set([...j.clocks.map(c=>c.technicianUserId),...j.events.map(e=>e.technicianUserId)])){
          if(!technicianNames.has(tech))continue;
          const bucket=individual.get(tech)??{labor:[],efficiency:[]};
          const minutes=actual===null?null:j.clocks.find(c=>c.technicianUserId===tech)?.accumulatedMinutes??null;
          const solo=j.clocks.length===1&&minutes!==null&&minutes>0;
          bucket.labor.push(orderDetail(r,minutes,`${j.jobNumber}: ${minutes===null?"verified clock unavailable":"recorded technician clock"}`,j.qcPassedAt,j.id));
          bucket.efficiency.push({...orderDetail(r,solo?guide:null,`${j.jobNumber}: ${!solo?(j.clocks.length>1?"shared job: guide allocation unavailable":"verified positive clock unavailable"):guide===null?"guide unavailable":`${guide} guide / ${minutes} actual min`}`,j.qcPassedAt,j.id),weight:solo?minutes:undefined});
          individual.set(tech,bucket);
        }
      }
    }
    for(const c of r.comebackCases)if(inPeriod(c.reportedAt,from,to)&&r.jobs.some(j=>j.id===c.originalRepairJobId))comebacks.push(orderDetail(r,1,`${c.caseNumber}: recorded comeback`,c.reportedAt,c.id));
  }
  const customerDetails=completed.filter(({r,exit})=>r.origin==="CUSTOMER_REPAIR"&&exit.customerHandover).map(({r,exit})=>{
    const promised=valid(r.promisedAt)&&r.promisedAt>=r.openedAt?r.promisedAt:null;
    return orderDetail(r,promised?Number(exit.at<=promised):null,promised?exit.at<=promised?"On or before recorded intake promise":"After recorded intake promise":"Recorded intake promise unavailable",exit.at);
  });
  const originalPromiseDetails=(cohort:typeof completed)=>cohort.filter(({r,exit})=>r.origin==="CUSTOMER_REPAIR"&&exit.customerHandover).map(({r,exit})=>{
    const evidence=r.originalPromise;
    const candidate=evidence&&valid(evidence.at)&&evidence.at>=r.openedAt&&between(evidence.recordedAt,r.openedAt,exit.at)?evidence.at:null;
    const conflict=candidate!==null&&(!valid(r.promisedAt)||+r.promisedAt!==+candidate);
    const original=conflict?null:candidate;
    return orderDetail(r,original?Number(exit.at<=original):null,original?`${exit.at<=original?"On or before":"After"} original intake promise (${original.toISOString()})`:conflict?"Original intake evidence conflicts with recorded intake promise":"Original intake promise unavailable",exit.at);
  });
  const originalPromise=baseline(metric("on-time-original","On-time vs original promise","RATE",originalPromiseDetails(completed),"Verified customer handover against the immutable canonical creation event, corroborated by intake. Missing, late or conflicting evidence excluded.","rate"),metric("prior-original","Prior original promise","RATE",originalPromiseDetails(prior),"","rate"));
  const technicians=[...individual].map(([id,b])=>({name:technicianNames.get(id)!,labor:metric(`tech-labor-${id}`,`${technicianNames.get(id)}: recorded labor`,"MINUTES",b.labor,"Verified completed-job clock minutes attributed to this technician; not utilization.","sum"),efficiency:metric(`tech-efficiency-${id}`,`${technicianNames.get(id)}: solo-job guide efficiency`,"RATE",b.efficiency,"Guide / verified positive clock minutes for single-technician jobs only. Shared jobs and unknown evidence excluded.","weighted")})).sort((a,b)=>a.name.localeCompare(b.name)||a.labor.key.localeCompare(b.labor.key));
  const revisedPromiseDetails=(cohort:typeof completed)=>cohort.filter(({r,exit})=>r.origin==="CUSTOMER_REPAIR"&&exit.customerHandover).map(({r,exit})=>{
    const revision=revisedPromiseAtCompletion(r.customerPromiseHistory,exit.at);
    if(!revision)return orderDetail(r,null,r.customerPromiseHistory?.state==="UNAVAILABLE"?"Revision evidence unavailable":"No verified revision before handover",exit.at);
    const onTime=exit.at<=new Date(revision.promisedAt),pastPrior=revision.priorPromiseAt&&new Date(revision.occurredAt)>new Date(revision.priorPromiseAt);
    return orderDetail(r,Number(onTime),`${onTime?"On or before":"After"} recorded commitment v${revision.version}${pastPrior?"; revision recorded after prior deadline":""}`,exit.at);
  });
  const revisedPromise=baseline(metric("on-time-revised","On-time vs revised promise","RATE",revisedPromiseDetails(completed),"Verified handover against latest customer commitment revision recorded before handover; excludes absent revision evidence. Intake measure is unchanged.","rate"),metric("prior-revised","Prior revised promise","RATE",revisedPromiseDetails(prior),"","rate"));
  const quality=[metric("first-pass","First-pass QC","RATE",qcDetails,"Passed first inspections / known first inspections (jobs).","rate"),metric("rework","QC failures","COUNT",reworkDetails,"Distinct jobs with a recorded failed QC inspection in the period.","count"),metric("comebacks","Reported comebacks","COUNT",comebacks,"Distinct linked comeback cases reported in the period; not an inferred recurrence rate.","count"),metric("on-time","On-time vs recorded intake promise","RATE",customerDetails,"Verified customer handover compared with the immutable intake promise. Internal scheduling targets are not customer commitments. Missing intake promise excluded.","rate"),originalPromise,revisedPromise,metric("labor","Recorded technician labor","MINUTES",laborDetails,"Sum of verified finished clock minutes on QC-passed jobs; incomplete clocked jobs excluded.","sum"),metric("efficiency","Team labor efficiency","RATE",efficiencyDetails,"Recorded guide minutes / actual clock minutes for verified positive-clock completed jobs; not an individual score.","weighted")];
  const vendorCohorts=new Map<string,{name:string;details:PerformanceDetail[]}>();
  for(const r of distinctOrders)for(const v of r.vendors){
    if(!v.vendorName||!inPeriod(v.returnedAt,from,to))continue;
    const key=v.vendorId??hashEnterpriseCommand(v.vendorName).slice(0,20);
    const bucket=vendorCohorts.get(key)??{name:v.vendorName,details:[]};
    const validReturn=between(v.sentAt,r.openedAt,v.returnedAt)&&v.events.some(e=>e.toStatus==="RETURNED"&&+e.occurredAt===+v.returnedAt!);
    bucket.details.push(orderDetail(r,validReturn?elapsed(v.sentAt,v.returnedAt):null,validReturn?"Recorded sent-to-return interval":"Vendor custody evidence incomplete",v.returnedAt,v.id));
    vendorCohorts.set(key,bucket);
  }
  const vendorMetrics=[...vendorCohorts].sort((a,b)=>a[1].name.localeCompare(b[1].name)).map(([key,b])=>metric("vendor-duration-"+key,b.name,"MINUTES",b.details,"Median elapsed sent-to-return interval per outside-vendor assignment returned in selected period; verified return event required."));
  const columnMetrics=[checkInMetric,stageMetrics[2],stageMetrics[3],...milestoneMetrics,stageMetrics[4],stageMetrics[5]];
  return {metrics,productionMetrics,approvalMetrics,inventoryMetrics,stageBottlenecks,vendorMetrics,aging,t2lMetrics,stageMetrics:[...stageMetrics,...milestoneMetrics],columnMetrics,waitMetrics,quality,technicians,all:[...metrics,...productionMetrics,...approvalMetrics,...inventoryMetrics,...stageBottlenecks,...vendorMetrics,...aging,...t2lMetrics,...stageMetrics,checkInMetric,...milestoneMetrics,...waitMetrics,...quality,...technicians.flatMap(t=>[t.labor,t.efficiency])],priorMetrics};
}
export const PERFORMANCE_MINUTE_MS=minute;
export const PERFORMANCE_DAY_MS=day;
export type PerformanceProjection=ReturnType<typeof projectReconPerformance>;
export type PerformanceAgingKey=ReconAgeBand;
export type PerformanceStageCode=ShopReconStageCode;
