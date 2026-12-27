import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation } from "@/server/enterprise-command/aggregate-mutation";
import { EnterpriseCommandConflictError, normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { getTmsReconReadScope, hasConstrainedReconGrant, tmsReconBoardEnabled } from "./read-service";
import { allowedDispatch, getReconWorkload, localClock, workloadActorOf, workloadUserSelect, type ReconWorkloadSummary } from "./workload-service";
import { normalizeReconSettings } from "./settings";

export const DISPATCHER_SUBJECT_TYPE="DISPATCHER_RESPONSIBILITY";
export const DISPATCHER_COMMAND_TYPE="CONFIRM_DISPATCHER";
export const dispatcherDate=(now:Date)=>localClock(now,"America/Chicago").date.toISOString().slice(0,10);
export const dispatcherSubjectId=(locationId:string,date:string)=>`${locationId}:${date}`;
export class DispatcherResponsibilityError extends Error {
  constructor(message:string,public readonly status=400){super(message);}
}
type Dispatcher=ReconWorkloadSummary["dispatcher"];
type Confirmation={locationId:string;date:string;dispatcherUserId:string;source:"DUTY"|"FALLBACK";sourceId:string;confirmedAt:string;version:number};
function asRecord(value:unknown):Record<string,unknown>{return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};}
/** A durable confirmation is usable only for the exact currently verified person,
 * source and business date. A historical confirmation never establishes authority. */
export function confirmedDispatcher(input:{locationId:string;date:string;dispatcher:Dispatcher;version:number;snapshot:unknown;actorUserId:string|null;now:Date}):Confirmation|null {
  const {dispatcher,locationId,date,version}=input;
  const row=asRecord(input.snapshot);
  if(dispatcher.source==="UNASSIGNED"||!dispatcher.dispatcher?.verified||!dispatcher.dispatcher.userId||!dispatcher.dispatcher.sourceId||version<1||
    row.locationId!==locationId||row.date!==date||row.source!==dispatcher.source||row.sourceId!==dispatcher.dispatcher.sourceId||
    row.dispatcherUserId!==dispatcher.dispatcher.userId||row.dispatcherUserId!==input.actorUserId||row.version!==version||
    typeof row.confirmedAt!=="string"||!Number.isFinite(Date.parse(row.confirmedAt))||
    new Date(row.confirmedAt)>input.now||dispatcherDate(new Date(row.confirmedAt))!==date)return null;
  return {locationId,date,dispatcherUserId:dispatcher.dispatcher.userId,source:dispatcher.source,sourceId:dispatcher.dispatcher.sourceId,confirmedAt:row.confirmedAt,version};
}

export async function readDispatcherConfirmation(database:Prisma.TransactionClient,organizationId:string,locationId:string,dispatcher:Dispatcher,now:Date) {
  const date=dispatcherDate(now),subjectId=dispatcherSubjectId(locationId,date);
  const aggregate=await database.enterpriseAggregateVersion.findUnique({where:{organizationId_domain_subjectType_subjectId:{organizationId,domain:"TMS_RECON",subjectType:DISPATCHER_SUBJECT_TYPE,subjectId}},select:{version:true,locationId:true}});
  if(aggregate&&aggregate.locationId!==locationId)throw new DispatcherResponsibilityError("Dispatcher confirmation scope changed.",409);
  const version=aggregate?.version??0;
  const ledger=version?await database.enterpriseCommandLedger.findFirst({where:{organizationId,locationId,domain:"TMS_RECON",subjectType:DISPATCHER_SUBJECT_TYPE,subjectId,commandType:DISPATCHER_COMMAND_TYPE,status:"SUCCEEDED",resultingVersion:version},select:{actorUserId:true,resultSnapshot:true}}):null;
  const confirmation=confirmedDispatcher({locationId,date,dispatcher,version,snapshot:ledger?.resultSnapshot,actorUserId:ledger?.actorUserId??null,now});
  return {version,date,confirmation};
}

export function normalizeDispatcherCommand(value:unknown) {
  const row=asRecord(value);
  const key=(v:unknown):v is string=>typeof v==="string"&&/^[-\w]{1,120}$/.test(v);
  if(Object.keys(row).some(k=>!["locationId","date","expectedSource","expectedSourceId","expectedVersion","idempotencyKey","reason"].includes(k))||
    !key(row.locationId)||typeof row.date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||
    (row.expectedSource!=="DUTY"&&row.expectedSource!=="FALLBACK")||!key(row.expectedSourceId)||!key(row.idempotencyKey)||
    typeof row.expectedVersion!=="number"||!Number.isSafeInteger(row.expectedVersion)||row.expectedVersion<0||
    typeof row.reason!=="string"||!row.reason.trim()||row.reason.length>450)throw new DispatcherResponsibilityError("Current dispatcher responsibility, version, request key and reason are required.");
  return {locationId:row.locationId,date:row.date,expectedSource:row.expectedSource as "DUTY"|"FALLBACK",expectedSourceId:row.expectedSourceId,expectedVersion:row.expectedVersion,idempotencyKey:row.idempotencyKey,reason:row.reason.trim()};
}
async function readScope(actor:AuthenticatedUser|null,locationId:string,now:Date) {
  if(!actor?.isActive)throw new DispatcherResponsibilityError("Authentication required.",401);
  if(!tmsReconBoardEnabled())throw new DispatcherResponsibilityError("TMS Recon is disabled.",403);
  if(!/^[-\w]{1,120}$/.test(locationId))throw new DispatcherResponsibilityError("A current location is required.");
  const scope=await getTmsReconReadScope(actor,now).catch(error=>{
    if(error instanceof Error&&(/Vehicle capability required:|Authentication required/.test(error.message)))throw new DispatcherResponsibilityError("Recon access is required.",403);
    throw error;
  });
  if(!scope.locationIds.includes(locationId))throw new DispatcherResponsibilityError("Location was not found.",404);
  return scope;
}

async function currentResponsibility(tx:Prisma.TransactionClient,scope:Awaited<ReturnType<typeof readScope>>,locationId:string,now:Date) {
  const {organizationId}=scope;
  const principal=await tx.user.findUnique({where:{id:scope.user.id},select:workloadUserSelect});
  if(!principal?.isActive)throw new DispatcherResponsibilityError("Authentication required.",401);
  const user=workloadActorOf(principal);
  const grants=await tx.vehicleCapabilityGrant.findMany({where:{userId:user.id,organizationId},select:{capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}});
  const locationIds=scope.locationIds.filter(id=>!hasConstrainedReconGrant(grants,"REPAIR_ORDER_VIEW",id,now)&&evaluateVehicleCapability({actor:user,grants,locationId:id,capability:"REPAIR_ORDER_VIEW",now}).allowed);
  if(!locationIds.includes(locationId))throw new DispatcherResponsibilityError("Location was not found.",404);
  const settings=await tx.tmsReconSettings.findMany({where:{organizationId,locationId:{in:locationIds}},select:{locationId:true,config:true}});
  const workloads=await getReconWorkload({user,grants,organizationId,locationIds},new Map(settings.map(s=>[s.locationId,normalizeReconSettings(s.config)])),now,tx,{includeResponsibilityIdentifiers:true});
  const workload=workloads.find(record=>record.locationId===locationId);
  if(!workload)throw new DispatcherResponsibilityError("Location was not found.",404);
  const dispatcher=workload.dispatcher;
  const ledger=await readDispatcherConfirmation(tx,organizationId,locationId,dispatcher,now);
  const flags=await tx.vehicleOperationsFeatureFlag.findMany({where:{organizationId}});
  const canConfirm=dispatcher.source!=="UNASSIGNED"&&dispatcher.dispatcher?.verified===true&&dispatcher.dispatcher.userId===user.id&&allowedDispatch(user,grants,locationId,now)&&evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,locationId).executable;
  return {user,dispatcher,ledger,canConfirm};
}
export async function getDispatcherResponsibility(actor:AuthenticatedUser|null,locationId:string) {
  const now=new Date(),scope=await readScope(actor,locationId,now);
  return prisma.$transaction(async tx=>{
    const {dispatcher,ledger,canConfirm}=await currentResponsibility(tx,scope,locationId,now);
    return {locationId,date:ledger.date,version:ledger.version,source:dispatcher.source,dispatcherName:dispatcher.dispatcher?.name??null,reason:dispatcher.reason,confirmedAt:ledger.confirmation?.confirmedAt??null,canConfirm:canConfirm&&!ledger.confirmation,expectedSourceId:canConfirm?dispatcher.dispatcher?.sourceId??null:null};
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
export async function confirmDispatcherResponsibility(actor:AuthenticatedUser|null,value:unknown) {
  const data=normalizeDispatcherCommand(value),now=new Date(),scope=await readScope(actor,data.locationId,now);
  const {locationId,date}=data;
  if(date!==dispatcherDate(now))throw new DispatcherResponsibilityError("This responsibility is from a different business date. Refresh first.",409);
  return prisma.$transaction(async tx=>{
    const {user,dispatcher,ledger,canConfirm}=await currentResponsibility(tx,scope,locationId,now);
    if(!canConfirm)throw new DispatcherResponsibilityError("Only the currently verified, authorized dispatcher can confirm their responsibility.",403);
    if(dispatcher.source!==data.expectedSource||dispatcher.dispatcher?.sourceId!==data.expectedSourceId)throw new DispatcherResponsibilityError("Dispatcher responsibility changed. Refresh and review.",409);
    const command=normalizeEnterpriseCommand({actorUserId:user.id,organizationId:scope.organizationId,locationId,domain:"TMS_RECON",subjectType:DISPATCHER_SUBJECT_TYPE,subjectId:dispatcherSubjectId(locationId,date),commandType:DISPATCHER_COMMAND_TYPE,expectedVersion:data.expectedVersion,idempotencyKey:data.idempotencyKey,reason:data.reason,payload:{locationId,date,source:data.expectedSource,sourceId:data.expectedSourceId}});
    return executeAggregateMutation(tx,command,"tms-recon.dispatcher.confirmed",async(_inner,version)=>{
      if(ledger.confirmation)throw new DispatcherResponsibilityError("Today's current dispatcher responsibility is already confirmed.",409);
      return {result:{locationId,date,dispatcherUserId:user.id,source:data.expectedSource,sourceId:data.expectedSourceId,confirmedAt:now.toISOString(),version}};
    });
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}).catch(error=>{
    if(error instanceof EnterpriseCommandConflictError||(error&&typeof error==="object"&&"code" in error&&["P2002","P2034"].includes(String(error.code))))throw new DispatcherResponsibilityError("Dispatcher responsibility changed or request key reused. Refresh and review.",409);
    throw error;
  });
}
