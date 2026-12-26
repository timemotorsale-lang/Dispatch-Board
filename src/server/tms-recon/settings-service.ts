import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { getTmsReconReadScope,hasConstrainedReconGrant } from "./read-service";
import { normalizeReconSettings,ReconSettingsValidationError } from "./settings";

export async function getReconSettingsAuthority(actor:AuthenticatedUser|null) {
  const now=new Date();
  const scope=await getTmsReconReadScope(actor,now);
  const allowed=scope.locationIds.filter(locationId=> !hasConstrainedReconGrant(scope.grants,"VEHICLE_ROLLOUT_MANAGE",locationId,now)&&evaluateVehicleCapability({actor:scope.user,grants:scope.grants,locationId,capability:"VEHICLE_ROLLOUT_MANAGE",now}).allowed);
  return {...scope,allowed};
}
export async function listReconSettings(actor:AuthenticatedUser|null) {
  const {organizationId,allowed}=await getReconSettingsAuthority(actor);
  if(!allowed.length) throw new Error("Recon settings authority required.");
  const locations=await prisma.location.findMany({where:{organizationId,id:{in:allowed}},select:{id:true,name:true},orderBy:{name:"asc"}});
  const records=await prisma.tmsReconSettings.findMany({where:{organizationId,locationId:{in:allowed}}});
  const byLocation=new Map(records.map(r=>[r.locationId,r]));
  return locations.map(location=>{const record=byLocation.get(location.id);return {locationId:location.id,name:location.name,version:record?.version??0,settings:normalizeReconSettings(record?.config??{}),updatedAt:record?.updatedAt.toISOString()??null};});
}
export async function updateReconSettings(actor:AuthenticatedUser|null, value:unknown) {
  if (!value || typeof value!=="object" || Array.isArray(value)) throw new ReconSettingsValidationError("Settings update must be an object.");
  const input=value as Record<string,unknown>;
  if(Object.keys(input).some(key=>!["locationId","config","reason","expectedVersion","idempotencyKey"].includes(key)))throw new ReconSettingsValidationError("Unexpected settings update field.");
  if(typeof input.locationId!=="string"||typeof input.reason!=="string"||!input.reason.trim()||input.reason.length>450||typeof input.idempotencyKey!=="string"||!/^[-\w]{1,120}$/.test(input.idempotencyKey)||typeof input.expectedVersion!=="number"||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0)throw new ReconSettingsValidationError("Location, reason, valid request key and non-negative version are required.");
  const {user,organizationId,allowed}=await getReconSettingsAuthority(actor);
  if(!allowed.includes(input.locationId))throw new Error("Recon settings authority required for this store.");
  const locationId=input.locationId;
  const config=normalizeReconSettings(input.config);
  const command=normalizeEnterpriseCommand({actorUserId:user.id,organizationId,locationId,domain:"TMS_RECON",subjectType:"SETTINGS",subjectId:locationId,commandType:"UPDATE_SETTINGS",expectedVersion:input.expectedVersion,idempotencyKey:input.idempotencyKey,reason:input.reason,payload:{source:"RECON_BOARD",config}});
  return executeAggregateMutation(prisma,command,"tms-recon.settings.updated",async(tx,version)=>{
    const old=await tx.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId,locationId}}});
    if((old?.version??0)!==command.expectedVersion)throw new Error("Settings changed. Refresh and review first.");
    const row=await tx.tmsReconSettings.upsert({where:{organizationId_locationId:{organizationId,locationId}},create:{organizationId,locationId,config,updatedByUserId:user.id,version},update:{config,updatedByUserId:user.id,version}});
    return {previous:old?{config:old.config,version:old.version}:null,result:{locationId,config:row.config,version:row.version,source:"RECON_BOARD"}};
  });
}
