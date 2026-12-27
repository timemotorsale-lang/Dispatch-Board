import type {Prisma} from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { evaluateVehicleCapability, type VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
import { canCompleteShopReconStage } from "@/server/shop-recon/policy";
import { evaluateReconCapacity, evaluateReconJobFit, type ReconCapacityAssignment, type ReconCapacityWorker } from "./capacity";
import { catalogJobRequirements } from "@/lib/catalog-job-readiness";
import { DEFAULT_RECON_SETTINGS, type ReconSettings } from "./settings";

export type WorkloadScope = {user:AuthenticatedUser; grants:VehicleCapabilityGrantRecord[]; organizationId:string; locationIds:string[]};
type Window = {businessDay:string; opensAtMinute:number; closesAtMinute:number; capacityOverride:number|null; validFrom:Date; validTo:Date|null};
type Availability = { active:boolean; resourceStatus:string; windows:Window[]; unavailable:boolean; locationAccess:boolean; staffDay:{status:string; startAcknowledgedAt:Date|null; startingBlockerCode:string|null; closedAt:Date|null}|null; attendance:Array<{state:string;openedAt:Date;closedAt:Date|null;onBreak:boolean}>; now:Date; settings:ReconSettings };
const technicalRoles = new Set(["Technician","Mechanic","Service Technician","Master Technician"]);
// StaffDay is global to the board date. Only exact canonical duties and a matching
// location resource/authorization may establish today's operational responsibility.
export const DISPATCHER_DUTIES = ["Dispatcher","Shop Dispatcher"] as const;
const dayNames = ["SUNDAY","MONDAY","TUESDAY","WEDNESDAY","THURSDAY","FRIDAY","SATURDAY"];
export function localClock(now:Date,timezone:string) {
  const fields=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now).map(x=>[x.type,x.value]));
  const date=new Date(`${fields.year}-${fields.month}-${fields.day}T00:00:00Z`);
  return {date,weekday:date.getUTCDay(),minute:Number(fields.hour)*60+Number(fields.minute)};
}
function currentWindow(w:Window,clock:ReturnType<typeof localClock>) {
  const day=dayNames.indexOf(w.businessDay),overnight=w.closesAtMinute<w.opensAtMinute;
  const today=day===clock.weekday&&clock.minute>=w.opensAtMinute&&(overnight||clock.minute<w.closesAtMinute);
  const yesterday=overnight&&day===(clock.weekday+6)%7&&clock.minute<w.closesAtMinute;
  const date=yesterday?new Date(+clock.date-86400000):clock.date;
  return (today||yesterday)&&w.validFrom<=date&&(!w.validTo||date<=w.validTo);
}
/** Current attendance and workday are separate evidence. Missing is not absent. */
export function reconStaffAvailability(input:Availability):boolean|null {
  if(!input.active||input.resourceStatus!=="ACTIVE"||input.unavailable||!input.locationAccess)return false;
  const clock=localClock(input.now,input.settings.timezone);
  if(input.settings.holidays.includes(clock.date.toISOString().slice(0,10)))return false;
  if(input.staffDay?.status==="CLOSED"||input.staffDay?.closedAt||input.staffDay?.startingBlockerCode)return false;
  // A current meal or operational unavailability is not a free capacity slot.
  if(input.attendance.some(s=>s.state==="ON_MEAL"||s.onBreak))return false;
  const open=input.attendance.filter(s=>s.state==="OPEN"&&s.openedAt<=input.now&&!s.closedAt);
  if(input.attendance.some(s=>s.state==="EXCEPTION")||open.length>1)return null;
  if(!open.length&&input.attendance.length&&input.attendance.every(s=>s.state==="CLOSED"&&s.closedAt&&s.closedAt<=input.now))return false;
  if(!input.windows.length)return null;
  const applicable=input.windows.filter(w=>currentWindow(w,clock));
  if(!applicable.length||applicable.every(w=>w.capacityOverride===0))return false;
  if(!input.staffDay||!["ACTIVE","AVAILABLE"].includes(input.staffDay.status)||!input.staffDay.startAcknowledgedAt||input.staffDay.startAcknowledgedAt>input.now||open.length!==1)return null;
  return true;
}

type Candidate={userId:string;name:string;verified:boolean;sourceId:string};
export function projectReconDispatcher(now:Date,settings:ReconSettings,duty:Candidate[],fallback:Candidate[]) {
  const unique=(list:Candidate[])=>[...new Map([...list].sort((a,b)=>b.sourceId.localeCompare(a.sourceId)).map(c=>[c.userId,c])).values()].filter(c=>list.filter(x=>x.userId===c.userId).every(x=>x.verified));
  const explicit=unique(duty), managers=unique(fallback);
  const unassigned=(reason:"MULTIPLE_DUTY"|"BEFORE_FALLBACK"|"NO_AUTHORIZED_FALLBACK"|"MULTIPLE_FALLBACK")=>({source:"UNASSIGNED" as const,dispatcher:null,reason});
  if(explicit.length===1)return {source:"DUTY" as const,dispatcher:explicit[0],reason:"VERIFIED_DUTY" as const};
  if(explicit.length>1)return unassigned("MULTIPLE_DUTY");
  if(localClock(now,settings.timezone).minute<settings.dispatcherFallbackMinute)return unassigned("BEFORE_FALLBACK");
  if(managers.length===1)return {source:"FALLBACK" as const,dispatcher:managers[0],reason:"AUTHORIZED_FALLBACK" as const};
  return unassigned(managers.length>1?"MULTIPLE_FALLBACK":"NO_AUTHORIZED_FALLBACK");
}
export function allowedDispatch(user:AuthenticatedUser,grants:VehicleCapabilityGrantRecord[],locationId:string,now:Date) {
  // Do not infer unrestricted authority from a constrained grant. This projection
  // has no particular job/owner against which to evaluate such constraints.
  if(grants.some(g=>g.capability==="REPAIR_ORDER_MANAGE"&&(!g.locationId||g.locationId===locationId)&&g.validFrom<=now&&(!g.validTo||g.validTo>=now)&&g.constraints!=null&&(typeof g.constraints!=="object"||Array.isArray(g.constraints)||Object.keys(g.constraints).length)))return false;
  return evaluateVehicleCapability({actor:user,grants,locationId,capability:"REPAIR_ORDER_MANAGE",now}).allowed&&canCompleteShopReconStage(user,"DISPATCH_WORK_STAGING","CUSTOMER_REPAIR").allowed;
}
export const workloadUserSelect={id:true,name:true,isActive:true,userRoles:{select:{role:{select:{name:true,roleDuties:{select:{duty:{select:{name:true}}}}}}}},userDuties:{select:{duty:{select:{name:true}}}}} as const;
type ResourceUser={id:string;name:string;isActive:boolean;userRoles:Array<{role:{name:string;roleDuties:Array<{duty:{name:string}}>}}>;userDuties:Array<{duty:{name:string}}>};
export function workloadActorOf(user:ResourceUser):AuthenticatedUser {
  const direct=user.userDuties.map(x=>x.duty.name),roleDefaults=user.userRoles.flatMap(x=>x.role.roleDuties.map(d=>d.duty.name));
  return {id:user.id,name:user.name,email:"",isActive:user.isActive,roles:user.userRoles.map(x=>x.role.name),duties:{direct,roleDefaults,all:[...new Set([...direct,...roleDefaults])]}};
}
/** Planning estimate, not a promise: guide time minus validated recorded labor. */
export function remainingGuideMinutes(job:{status:string;laborGuideMinutes:number;laborClocks:Array<{state:string;accumulatedMinutes:number;startedAt:Date|null;lastResumedAt:Date|null}>},now:Date):number|null {
  if(!Number.isSafeInteger(job.laborGuideMinutes)||job.laborGuideMinutes<=0)return null;
  if(!job.laborClocks.length)return ["AUTHORIZED","READY_FOR_REPAIR"].includes(job.status)?job.laborGuideMinutes:null;
  let used=0;
  for(const clock of job.laborClocks){
    if(!Number.isSafeInteger(clock.accumulatedMinutes)||clock.accumulatedMinutes<0)return null;
    if(clock.state==="NOT_STARTED"&&clock.accumulatedMinutes===0&&!clock.startedAt)continue;
    if(!clock.startedAt||clock.startedAt>now||!["RUNNING","PAUSED","FINISHED"].includes(clock.state))return null;
    used+=clock.accumulatedMinutes;
    if(clock.state==="RUNNING"){
      if(!clock.lastResumedAt||clock.lastResumedAt<clock.startedAt||clock.lastResumedAt>now)return null;
      used+=Math.floor((+now-+clock.lastResumedAt)/60000);
    }
  }
  // An overrun is unknown, not zero remaining on unfinished work.
  return used<job.laborGuideMinutes?job.laborGuideMinutes-used:null;
}
export type ReconWorkloadSummary={locationId:string;locationName:string;capacity:ReturnType<typeof evaluateReconCapacity>;dispatcher:ReturnType<typeof projectReconDispatcher>;rosterNote:string;jobFit:ReturnType<typeof evaluateReconJobFit>};
/** No writes; all attendance evidence is consumed server-side and omitted from the result. */
export async function getReconWorkload(scope:WorkloadScope,settingsByLocation:ReadonlyMap<string,ReconSettings>,now=new Date(),database:Prisma.TransactionClient=prisma,options:{includeResponsibilityIdentifiers?:boolean}={}):Promise<ReconWorkloadSummary[]> {
  const {organizationId,locationIds}=scope;
  if(!locationIds.length)return [];
  const day=localClock(now,"America/Chicago").date,previous=new Date(+day-86400000);
  const locationFilter={organizationId,locationId:{in:locationIds}};
  const locations=await database.location.findMany({where:{organizationId,id:{in:locationIds}},select:{id:true,name:true}});
  const [resources,access,dispatches,waitingJobs,board]=await Promise.all([
    database.schedulableResource.findMany({where:{...locationFilter,userId:{not:null},resourceType:{organizationId,kind:"STAFF",isActive:true},effectiveFrom:{lte:day},OR:[{effectiveTo:null},{effectiveTo:{gte:day}}]},select:{id:true,userId:true,locationId:true,status:true,resourceType:{select:{visibilityClass:true}},user:{select:workloadUserSelect},operatingWindows:{where:{validFrom:{lte:day},OR:[{validTo:null},{validTo:{gte:previous}}]},select:{businessDay:true,opensAtMinute:true,closesAtMinute:true,capacityOverride:true,validFrom:true,validTo:true}},unavailability:{where:{startsAt:{lte:now},endsAt:{gt:now}},select:{id:true}}}}),
    database.userLocationAccess.findMany({where:{locationId:{in:locationIds},location:{organizationId},validFrom:{lte:day},OR:[{validTo:null},{validTo:{gte:day}}]},select:{userId:true,locationId:true,canParticipate:true,user:{select:workloadUserSelect}}}),
    database.repairJobDispatch.findMany({where:{...locationFilter,status:{in:["ACTIVE","STAGED"]},repairJob:{organizationId,status:{notIn:["QC_PASSED","CANCELLED"]},repairOrder:{...locationFilter,closedAt:null,vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}}}}},select:{id:true,locationId:true,technicianUserId:true,status:true,repairJob:{select:{id:true,status:true,laborGuideMinutes:true,laborClocks:{where:{organizationId},select:{state:true,accumulatedMinutes:true,startedAt:true,lastResumedAt:true}},repairOrder:{select:{id:true,origin:true,locationId:true}}}}}}),
    database.repairJob.findMany({where:{organizationId,status:"READY_FOR_REPAIR",dispatches:{none:{status:{in:["ACTIVE","STAGED"]}}},repairOrder:{...locationFilter,closedAt:null,vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}}}},select:{id:true,repairOrderId:true,authorizedLineKey:true,requiredSkills:true,requiredCertifications:true,laborGuideMinutes:true,repairOrder:{select:{locationId:true,origin:true}}}}),
    database.boardDay.findUnique({where:{date:day},select:{generationStatus:true}}),
  ]);
  // Build candidate set only from actual scoped staff resources, explicit location
  // membership, or canonical dispatch; never from the site's active user count.
  const ids=[...new Set([...resources.flatMap(r=>r.userId?[r.userId]:[]),...access.map(a=>a.userId),...dispatches.map(d=>d.technicianUserId)])];
  const [qualifications,attendance,staffDays,grants,resourceConflicts,externalCommitments]=await Promise.all([
    database.technicianQualification.findMany({where:{organizationId,technicianUserId:{in:ids},effectiveFrom:{lte:now},OR:[{effectiveTo:null},{effectiveTo:{gte:now}}],verifiedAt:{lte:now}},select:{technicianUserId:true,type:true,code:true,sourceReference:true,verifiedByUserId:true}}),
    database.timeAttendanceSession.findMany({where:{...locationFilter,staffUserId:{in:ids},workDate:{in:[day,previous]},openedAt:{lte:now}},select:{staffUserId:true,locationId:true,workDate:true,state:true,openedAt:true,closedAt:true,breaks:{where:{...locationFilter,startAt:{lte:now},OR:[{endAt:null},{endAt:{gt:now}}]},select:{id:true}}}}),
    database.staffDay.findMany({where:{userId:{in:ids},boardDay:{date:day}},select:{userId:true,status:true,startAcknowledgedAt:true,startingBlockerCode:true,closedAt:true,dutyItems:{where:{sourceDuty:{name:{in:[...DISPATCHER_DUTIES]}}},select:{id:true,sourceDuty:{select:{name:true}}}}}}),
    database.vehicleCapabilityGrant.findMany({where:{organizationId,userId:{in:ids},OR:[{locationId:null},{locationId:{in:locationIds}}]},select:{userId:true,capability:true,locationId:true,constraints:true,effect:true,validFrom:true,validTo:true}}),
    // Cross-store conflicts are checked internally and never expose other locations or jobs.
    database.schedulableResource.findMany({where:{organizationId,userId:{in:ids},status:"ACTIVE",resourceType:{organizationId,kind:"STAFF",isActive:true},effectiveFrom:{lte:day},OR:[{effectiveTo:null},{effectiveTo:{gte:day}}]},select:{id:true,userId:true,locationId:true}}),
    database.repairJobDispatch.findMany({where:{organizationId,technicianUserId:{in:ids},status:{in:["ACTIVE","STAGED"]},repairJob:{organizationId,repairOrder:{organizationId,closedAt:null}}},select:{id:true,technicianUserId:true,locationId:true}}),
  ]);
  const verifiedQualifications=qualifications.filter(q=>q.code.trim()&&q.sourceReference.trim()&&q.verifiedByUserId.trim());
  const qualifiedIds=new Set(verifiedQualifications.map(q=>q.technicianUserId));
  return locations.map(location=>{
    const locationId=location.id,settings=settingsByLocation.get(locationId)??DEFAULT_RECON_SETTINGS;
    const scopedResources=resources.filter(r=>r.locationId===locationId), scopedAccess=access.filter(a=>a.locationId===locationId&&a.canParticipate);
    const scopedDispatches=dispatches.filter(d=>d.locationId===locationId&&d.repairJob.repairOrder.locationId===locationId);
    const actors=new Map<string,ResourceUser>();
    for(const a of scopedAccess)actors.set(a.userId,a.user);
    for(const r of scopedResources)if(r.user)actors.set(r.user.id,r.user);
    const assignedIds=new Set(scopedDispatches.map(d=>d.technicianUserId));
    const technicians=[...actors.values()].filter(u=>u.isActive&&(qualifiedIds.has(u.id)||assignedIds.has(u.id)||u.userRoles.some(r=>technicalRoles.has(r.role.name))));
    const available=(u:ResourceUser):boolean|null=>{
      const own=scopedResources.filter(r=>r.userId===u.id&&r.status==="ACTIVE");
      const resource=own.length===1?own[0]:undefined;
      if(!resource||resource.resourceType.visibilityClass!=="OPERATIONAL")return null;
      const a=attendance.filter(s=>s.staffUserId===u.id&&s.locationId===locationId&&(+s.workDate===+day||!s.closedAt));
      // Multiple scoped location resources for the same person are not redundant capacity.
      if(resourceConflicts.some(r=>r.userId===u.id&&(r.locationId!==locationId||r.id!==resource.id)))return null;
      if(externalCommitments.some(d=>d.technicianUserId===u.id&&!scopedDispatches.some(local=>local.id===d.id)))return null;
      return reconStaffAvailability({active:u.isActive,resourceStatus:resource.status,windows:resource.operatingWindows,unavailable:resource.unavailability.length>0,locationAccess:scopedAccess.some(x=>x.userId===u.id),staffDay:staffDays.find(s=>s.userId===u.id)??null,attendance:a.map(s=>({state:s.state,openedAt:s.openedAt,closedAt:s.closedAt,onBreak:s.breaks.length>0})),now,settings});
    };
    const workers:ReconCapacityWorker[]=technicians.map(u=>({userId:u.id,name:u.name,available:available(u),qualified:qualifiedIds.has(u.id)?true:null}));
    const assignments:ReconCapacityAssignment[]=scopedDispatches.map(d=>({workerId:d.technicianUserId,repairOrderId:d.repairJob.repairOrder.id,jobId:d.repairJob.id,customerRepair:d.repairJob.repairOrder.origin==="CUSTOMER_REPAIR",status:d.status==="ACTIVE"?"ACTIVE":"STAGED",estimatedRemainingMinutes:remainingGuideMinutes(d.repairJob,now)}));
    // A generated daily board is not proof that every technical worker is in the
    // scheduling roster. Require complete matching resource/membership coverage,
    // a positive roster, and representation of all canonical assignment owners.
    const rosterComplete=board?.generationStatus==="GENERATED"&&workers.length>0&&workers.every(w=>scopedResources.some(r=>r.userId===w.userId&&r.resourceType.visibilityClass==="OPERATIONAL")&&scopedAccess.some(a=>a.userId===w.userId))&&[...assignedIds].every(id=>workers.some(w=>w.userId===id));
    const capacity=evaluateReconCapacity({workers,assignments,rosterComplete,customerWaiting:waitingJobs.some(j=>j.repairOrder.locationId===locationId&&j.repairOrder.origin==="CUSTOMER_REPAIR"),activeOrdersPerWorker:settings.advisoryActiveOrdersPerWorker,customerReservationPercent:settings.customerCapacityPercent});
    const jobs=waitingJobs.filter(job=>job.repairOrder.locationId===locationId).map(job=>{
      const validCodes=(values:unknown):values is string[]=>Array.isArray(values)&&values.every(value=>typeof value==="string"&&value.trim()===value&&value.length>0);
      const requirements=typeof job.authorizedLineKey==="string"&&validCodes(job.requiredSkills)&&validCodes(job.requiredCertifications)?catalogJobRequirements(job.authorizedLineKey,{requiredSkills:job.requiredSkills,requiredCertifications:job.requiredCertifications}):null;
      return {id:job.id,repairOrderId:job.repairOrderId,requiredSkills:requirements?.requiredSkills??null,requiredCertifications:requirements?.requiredCertifications??null,guideMinutes:Number.isSafeInteger(job.laborGuideMinutes)&&job.laborGuideMinutes>0?job.laborGuideMinutes:null};
    });
    const jobFit=evaluateReconJobFit({workers,assignments,jobs,qualifications:verifiedQualifications,rosterComplete,activeOrdersPerWorker:settings.advisoryActiveOrdersPerWorker});
    const candidates=[...actors.values()].flatMap(u=>{
      const staff=staffDays.find(s=>s.userId===u.id), resource=scopedResources.find(r=>r.userId===u.id);
      const verified=available(u)===true&&allowedDispatch(workloadActorOf(u),grants.filter(g=>g.userId===u.id),locationId,now);
      return [{u,verified,duties:staff?.dutyItems??[],resource}];
    });
    const dispatcher=projectReconDispatcher(now,settings,candidates.flatMap(c=>c.duties.map(d=>({userId:c.u.id,name:c.u.name,verified:c.verified,sourceId:d.id}))),candidates.filter(c=>c.u.userRoles.some(r=>r.role.name==="Service Department Manager")&&c.resource).map(c=>({userId:c.u.id,name:c.u.name,verified:c.verified,sourceId:c.resource!.id})));
    // Operational assignment responsibility is visible; staffing details are not.
    // A non-dispatch-authorized reader receives only aggregate coverage and the
    // responsible dispatcher display name, never raw attendance or staff IDs.
    const canDispatch=allowedDispatch(scope.user,scope.grants,locationId,now);
    const visibleDispatcher=dispatcher.dispatcher&&!canDispatch&&!options.includeResponsibilityIdentifiers?{...dispatcher,dispatcher:{...dispatcher.dispatcher,userId:"",sourceId:""}}:dispatcher;
    return {locationId,locationName:location.name,capacity:canDispatch?capacity:{...capacity,workforce:[]},dispatcher:visibleDispatcher,jobFit:canDispatch?jobFit:{...jobFit,jobs:[]},rosterNote:capacity.capacityKnown?"Verified advisory staffing; job fit is personnel-only.":"Staffing coverage incomplete; available capacity unverified."};
  });
}
