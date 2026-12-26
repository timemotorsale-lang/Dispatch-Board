import {hashEnterpriseCommand} from "@/server/enterprise-command/domain";
import {createOperationalCalendar} from "./operations-intelligence";
import type {ReconSettings} from "./settings";

export type ReconAlertKind="ASSIGNMENT"|"APPROVAL"|"APPROVAL_ESCALATION_1"|"APPROVAL_ESCALATION_2"|"PARTS_RECEIVED"|"PARTS_REQUIRED_LATE"|"PROMISE_TODAY"|"PROMISE_OVERDUE"|"STAGE_OVERDUE"|"QC_FAILED"|"QC_REPEAT_FAILURE"|"REWORK"|"READY"|"REOPENED_HANDOFF";
export type ReconAlertRoute="OWNER"|"TECHNICIAN"|"INVENTORY_MANAGER"|"GM"|"DISPATCHER";
export type ReconAlertCandidate={key:string;kind:ReconAlertKind;repairOrderId:string;locationId:string;evidenceId:string;evidenceActorId:string;occurredAt:string;route:ReconAlertRoute;preferredUserId:string|null;label:string};
type Timestamped={id:string;at:Date;actorId:string};
export type ReconAlertSource={
  id:string;locationId:string;ownerId:string;origin:string;closed:boolean;targetAt:Date;stage:string;stageStartedAt:Date;scopeVersion:number;stageActorId:string;
  promisedAt:Date|null;promiseActorId:string;promiseRevisionKey?:string;
  estimate:{id:string;version:number;status:string;presentedAt:Date;authorId:string;decision:{id:string;disposition:string;at:Date;actorId:string}|null}|null;
  dispatches:Array<Timestamped&{technicianId:string}>;
  parts:Array<{id:string;status:string;requiredAt:Date;required:number;reserved:number;actorId:string;receipts:Timestamped[]}>;
  qc:Array<{jobId:string;inspections:Array<Timestamped&{disposition:string;version:number}>}>;
  rework:Timestamped|null;ready:Timestamped|null;reopenedHandoff?:Timestamped|null;
};
export function reconInternalAlertsEnabled(env:NodeJS.ProcessEnv=process.env){
  return env.TMS_RECON_BOARD==="LIVE"&&env.TMS_RECON_INTERNAL_ALERTS==="LIVE";
}
export function reconAlertInBusinessHours(now:Date,settings:ReconSettings){
  const calendar=createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays});
  return calendar.intervals(now,new Date(+now+1)).length>0;
}
/** Candidates are observations of canonical data, not assignments, authorizations, or stage writes. */
export function deriveReconAlerts(order:ReconAlertSource,now:Date,settings:ReconSettings):ReconAlertCandidate[]{
  if(order.closed)return [];
  const calendar=createOperationalCalendar({timezone:settings.timezone,windows:settings.businessWindows,closedDates:settings.holidays});
  const items:ReconAlertCandidate[]=[];
  const add=(kind:ReconAlertKind,evidenceId:string,at:Date,actorId:string,route:ReconAlertRoute,label:string,preferredUserId:string|null=null)=>{
    if(!evidenceId||!actorId||!Number.isFinite(+at)||at>now)return;
    const key=hashEnterpriseCommand({repairOrderId:order.id,kind,evidenceId});
    items.push({key,kind,repairOrderId:order.id,locationId:order.locationId,evidenceId,evidenceActorId:actorId,occurredAt:at.toISOString(),route,label,preferredUserId});
  };
  const owner=order.ownerId;
  // Reopening a completed handoff does not revive approval/parts/QC evidence from the former repair cycle.
  if(order.reopenedHandoff){const e=order.reopenedHandoff;add("REOPENED_HANDOFF",e.id,e.at,e.actorId,"OWNER","Reopened handoff - review service closeout",owner);return items;}
  const e=order.estimate,d=e?.decision;
  if(e?.status==="PRESENTED"&&(!d||["DEFERRED","PARTIAL","EXPIRED","REVOKED"].includes(d.disposition))){
    // Each new exact revision or unresolved decision is its own cycle. Never escalate rejected/accepted work.
    const evidenceId=e.id+":"+(d?.id??"initial"),at=d?.at??e.presentedAt,actor=d?.actorId??e.authorId;
    add("APPROVAL",evidenceId,at,actor,order.origin==="INVENTORY_RECON"?"INVENTORY_MANAGER":"OWNER","Estimate v"+e.version+(d?.disposition==="PARTIAL"?" — partial approval":" — approval review"),owner);
    const elapsed=at<=now?calendar.minutes(at,now):0;
    if(elapsed>=settings.approvalEscalationMinutes[0])add("APPROVAL_ESCALATION_1",evidenceId,at,actor,"GM","Approval follow-up — first escalation");
    if(elapsed>=settings.approvalEscalationMinutes[1])add("APPROVAL_ESCALATION_2",evidenceId,at,actor,"DISPATCHER","Approval follow-up — second escalation");
  }
  for(const dispatch of order.dispatches)add("ASSIGNMENT",dispatch.id,dispatch.at,dispatch.actorId,"TECHNICIAN","Repair assignment",dispatch.technicianId);
  for(const part of order.parts){
    if(["CANCELLED","RELEASED"].includes(part.status))continue;
    if(part.required>part.reserved&&part.requiredAt<now)add("PARTS_REQUIRED_LATE",part.id+":"+part.requiredAt.toISOString(),part.requiredAt,part.actorId,"OWNER","Required parts overdue",owner);
    for(const receipt of part.receipts)add("PARTS_RECEIVED",receipt.id,receipt.at,receipt.actorId,"OWNER","Parts receipt recorded",owner);
  }
  const promise=order.promisedAt;
  if(promise){
    if(promise<now)add("PROMISE_OVERDUE",promise.toISOString()+(order.promiseRevisionKey?`:${order.promiseRevisionKey}`:""),promise,order.promiseActorId,"OWNER","Customer promise overdue",owner);
    else if(calendar.localDate(promise)===calendar.localDate(now))add("PROMISE_TODAY",promise.toISOString()+(order.promiseRevisionKey?`:${order.promiseRevisionKey}`:""),now,order.promiseActorId,"OWNER","Customer promise due today",owner);
  }
  if(order.targetAt<now)add("STAGE_OVERDUE",order.stage+":"+order.scopeVersion+":"+order.targetAt.toISOString(),order.targetAt,order.stageActorId,"OWNER","Stage target overdue",owner);
  for(const job of order.qc){
    const inspections=[...job.inspections].filter(x=>x.at<=now).sort((a,b)=>a.version-b.version);
    const last=inspections.at(-1);
    if(last?.disposition!=="FAILED")continue;
    // A pass starts a new repair-cycle observation; require contiguous inspection versions for repeat failure.
    const passedIndex=inspections.findLastIndex(x=>x.disposition==="PASSED");
    const cycle=inspections.slice(passedIndex+1);
    const contiguous=cycle.every((x,i)=>i===0?x.version===(passedIndex<0?1:inspections[passedIndex].version+1)&&(passedIndex<0||x.at>=inspections[passedIndex].at):x.version===cycle[i-1].version+1&&x.at>=cycle[i-1].at);
    const first=cycle[0];
    if(first?.disposition==="FAILED")add("QC_FAILED",job.jobId+":"+first.id,first.at,first.actorId,"OWNER","QC failed — rework required",owner);
    const second=cycle[1];
    if(contiguous&&second?.disposition==="FAILED")add("QC_REPEAT_FAILURE",job.jobId+":"+first.id,second.at,second.actorId,"DISPATCHER","Second QC failure in repair cycle");
  }
  if(order.rework)add("REWORK",order.rework.id,order.rework.at,order.rework.actorId,"OWNER","Rework required",owner);
  if(order.ready)add("READY",order.ready.id,order.ready.at,order.ready.actorId,"OWNER","Release readiness recorded — review pickup/handoff",owner);
  return [...new Map(items.map(item=>[item.key,item])).values()];
}

/** Urgent outside-hours delivery is opt-in, internal only, and limited to verified repeat QC failure. */
export function reconAlertOpeningRoute(item:ReconAlertCandidate,staffed:boolean,settings:ReconSettings):ReconAlertRoute|null{
  if(staffed)return item.route;
  return settings.afterHoursQcEscalation&&item.kind==="QC_REPEAT_FAILURE"?"GM":null;
}

/** A presentation-only noise group: every exact evidence event remains durable and independently acknowledgeable. */
export function routineReconAlertGroups<T extends ReconAlertCandidate&{recipientUserId:string|null;state:string}>(items:T[],enabledLocations:ReadonlySet<string>):ReadonlyMap<string,string>{
  const groups=new Map<string,string>(),buckets=new Map<string,T[]>();
  for(const item of items){
    if(!enabledLocations.has(item.locationId)||item.state!=="OPEN"||!item.recipientUserId||!["ASSIGNMENT","PARTS_RECEIVED"].includes(item.kind)||!Number.isFinite(Date.parse(item.occurredAt)))continue;
    const bucket=JSON.stringify([item.locationId,item.repairOrderId,item.kind,item.route,item.recipientUserId]);
    const members=buckets.get(bucket)??[];members.push(item);buckets.set(bucket,members);
  }
  for(const members of buckets.values()){
    members.sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)||a.key.localeCompare(b.key));
    let cohort:T[]=[];
    const flush=()=>{if(cohort.length>1)for(const item of cohort)groups.set(item.key,cohort[0].key);};
    for(const item of members){if(cohort.length&&Date.parse(item.occurredAt)-Date.parse(cohort[0].occurredAt)>=30*60_000){flush();cohort=[];}cohort.push(item);}flush();
  }
  return groups;
}
