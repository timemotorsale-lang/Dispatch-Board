import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation, toJson } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { isGeneralManager } from "@/server/policies/access";
import { assessReconTrack, type ReconTrackAssessment } from "./classification";
import { getTmsReconReadScope, hasConstrainedReconGrant } from "./read-service";
import { normalizeReconSettings } from "./settings";
import { currentTrackBasis, trackEvidenceSelect } from "./track-evidence";

function record(value:unknown):Record<string,unknown> {
  if (!value || typeof value!=="object" || Array.isArray(value)) throw new Error("Track assessment must be an object.");
  return value as Record<string,unknown>;
}
function nullableNumber(value:unknown, label:string, max:number, integer=false):number|null {
  if (value===null) return null;
  if (typeof value!=="number" || !Number.isFinite(value) || value<0 || value>max || (integer&&!Number.isSafeInteger(value))) throw new Error(`${label} must be a nonnegative ${integer?"whole ":""}number or unknown.`);
  return value;
}
function nullableChoice<T extends string>(value:unknown, choices:readonly T[], label:string):T|null {
  if (value===null) return null;
  if (typeof value!=="string" || !choices.includes(value as T)) throw new Error(`${label} is invalid or missing.`);
  return value as T;
}
function nullableRisk(value:unknown):boolean|null {
  if (typeof value!=="boolean"&&value!==null) throw new Error("Each safety concern must be explicitly yes, no, or unknown.");
  return value;
}
export function normalizeReconAssessment(value:unknown) {
  const raw=record(value);
  if (Object.keys(raw).some(key=>!["expectedVersion","idempotencyKey","reason","complexity","expectedCompletionBusinessMinutes","expectedPartsWaitBusinessDays","subletStatus","risk","override"].includes(key))) throw new Error("Unexpected track assessment field; canonical cost, diagnosis and evidence references are server-derived.");
  if (typeof raw.expectedVersion!=="number" || !Number.isSafeInteger(raw.expectedVersion)||raw.expectedVersion<0 || typeof raw.idempotencyKey!=="string"||!/^[-\w]{1,120}$/.test(raw.idempotencyKey)||typeof raw.reason!=="string"||!raw.reason.trim()||raw.reason.length>450) throw new Error("Reason, valid action key and current version are required.");
  if (raw.override!==undefined && typeof raw.override!=="boolean") throw new Error("Override must be an explicit boolean.");
  const risk=record(raw.risk);
  if(Object.keys(risk).some(key=>!["structural","airbagRestraint","flood","highVoltage"].includes(key))) throw new Error("Unknown safety concern.");
  return {expectedVersion:raw.expectedVersion,idempotencyKey:raw.idempotencyKey,reason:raw.reason.trim(),override:raw.override===true,
    complexity:nullableChoice(raw.complexity,["STRAIGHTFORWARD","COMPLEX"] as const,"Complexity"),
    expectedCompletionBusinessMinutes:nullableNumber(raw.expectedCompletionBusinessMinutes,"Expected completion",525600,true),
    expectedPartsWaitBusinessDays:nullableNumber(raw.expectedPartsWaitBusinessDays,"Expected parts wait",365),
    subletStatus:nullableChoice(raw.subletStatus,["NOT_REQUIRED","AVAILABLE","UNAVAILABLE"] as const,"Sublet availability"),
    risk:{structural:nullableRisk(risk.structural),airbagRestraint:nullableRisk(risk.airbagRestraint),flood:nullableRisk(risk.flood),highVoltage:nullableRisk(risk.highVoltage)}};
}
/** Labor-guide minutes are recorded per canonical labor line; zero/default or absent is unknown. */
export function estimateLaborMinutes(lineItems:unknown):number|null {
  if (!Array.isArray(lineItems)) return null;
  const labor=lineItems.filter(line=>line&&typeof line==="object"&&!Array.isArray(line)&&line.type==="LABOR");
  if (!labor.length || labor.some(line=>typeof line.laborGuideMinutes!=="number"||!Number.isSafeInteger(line.laborGuideMinutes)||line.laborGuideMinutes<=0)) return null;
  const total=labor.reduce((sum,line)=>sum+line.laborGuideMinutes,0);
  return Number.isSafeInteger(total)?total:null;
}
/** Explicit, authorized inventory assessment. This command never changes an RO or authorizes spending. */
export async function assessTmsReconOrder(actor:AuthenticatedUser|null,repairOrderId:string,value:unknown) {
  const request=normalizeReconAssessment(value), now=new Date();
  const scope=await getTmsReconReadScope(actor,now),{user,organizationId,locationIds}=scope;
  if (request.override&&!isGeneralManager(user)) throw new Error("General Manager authority is required for a Full-to-Rapid exception.");
  return prisma.$transaction(async tx=>{
    const principal=await tx.user.findUnique({where:{id:user.id},select:{isActive:true}});
    if(!principal?.isActive) throw new Error("Authentication required.");
    const order=await tx.repairOrder.findFirst({where:{id:repairOrderId,organizationId,locationId:{in:locationIds},origin:"INVENTORY_RECON",vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}}},select:{locationId:true,ownerUserId:true,closedAt:true,tmsReconTrack:true,...trackEvidenceSelect(organizationId)}});
    if(!order||order.closedAt) throw new Error("Open inventory repair order was not found.");
    if(order.shopReconLifecycle&&(order.shopReconLifecycle.organizationId!==organizationId||order.shopReconLifecycle.locationId!==order.locationId)) throw new Error("Repair order was not found.");
    if(order.tmsReconTrack&&(order.tmsReconTrack.organizationId!==organizationId||order.tmsReconTrack.locationId!==order.locationId)) throw new Error("Track scope must be reconciled before assessment.");
    const grants=await tx.vehicleCapabilityGrant.findMany({where:{userId:user.id,organizationId},select:{capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}});
    const estimate=order.estimateVersions[0], approval=estimate?.authorizations.find(item=>item.repairOrderId===order.id), diagnosis=order.diagnosisVersions[0];
    const allowed=(capability:VehicleCapability)=>!hasConstrainedReconGrant(grants,capability,order.locationId,now)&&evaluateVehicleCapability({actor:user,grants,capability,locationId:order.locationId,now,resourceOwnerUserId:order.ownerUserId,...(capability==="SERVICE_BILLING_VIEW"?{requestedFields:["totalCents","lineItems"],amountCents:estimate?.totalCents,cumulativeRelatedAmountCents:estimate?.totalCents}:{})}).allowed;
    if(!allowed("REPAIR_ORDER_VIEW")||!allowed("INVENTORY_RECON_MANAGE")||!allowed("SERVICE_BILLING_VIEW")) throw new Error("Scoped inventory recon and billing-view authority are required for an assessment.");
    const flags=await tx.vehicleOperationsFeatureFlag.findMany({where:{organizationId}});
    if(!evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,order.locationId).executable) throw new Error("Shop Operations mutations are not enabled.");
    const attestation={complexity:request.complexity,expectedCompletionBusinessMinutes:request.expectedCompletionBusinessMinutes,expectedPartsWaitBusinessDays:request.expectedPartsWaitBusinessDays,subletStatus:request.subletStatus,risk:request.risk};
    const command=normalizeEnterpriseCommand({actorUserId:user.id,organizationId,locationId:order.locationId,domain:"TMS_RECON",subjectType:"TRACK",subjectId:order.id,commandType:"ASSESS_TRACK",expectedVersion:request.expectedVersion,idempotencyKey:request.idempotencyKey,reason:request.reason,payload:{source:"RECON_BOARD",attestation,overrideRequested:request.override}});
    return executeAggregateMutation(tx,command,"tms-recon.track.assessed",async(inner,version)=>{
      const old=order.tmsReconTrack;
      if((old?.version??0)!==request.expectedVersion) throw new Error("Assessment changed. Refresh and review first.");
      const settingsRow=await inner.tmsReconSettings.findUnique({where:{organizationId_locationId:{organizationId,locationId:order.locationId}}});
      const settings=normalizeReconSettings(settingsRow?.config??{});
      const {basis,parts,vendors,estimateCurrent,evidenceFingerprint}=currentTrackBasis(order,organizationId,settingsRow?.version??0,now);
      const evidenceReferences=[`STAFF_ATTESTATION:${user.id}:${now.toISOString()}`,...(diagnosis?[`DIAGNOSIS:${diagnosis.id}:v${diagnosis.version}`]:[]),...(estimate?[`ESTIMATE:${estimate.id}:v${estimate.version}`]:[]),...(approval?[`AUTHORIZATION:${approval.id}`]:[])];

      for(const part of parts) evidenceReferences.push(`PART_DEMAND:${part.id}:v${part.version}`);
      for(const vendor of vendors) evidenceReferences.push(`VENDOR_WORK:${vendor.id}:v${vendor.version}`);
      const conflicts:string[]=[];
      // Staff forecasts are attributed, not invented from requiredAt, promises or an optional offer.
      // A positive conflict leaves availability unknown rather than incorrectly deeming a part ready.
      let expectedPartsWaitBusinessDays=attestation.expectedPartsWaitBusinessDays;
      if(expectedPartsWaitBusinessDays===0&&parts.some(p=>p.reserved<p.required)){expectedPartsWaitBusinessDays=null;conflicts.push("UNRESERVED_PARTS_CONFLICT");}
      let subletStatus=attestation.subletStatus;
      if(vendors.length&&subletStatus==="NOT_REQUIRED"){subletStatus=null;conflicts.push("OPEN_SUBLET_CONFLICT");}
      if(subletStatus==="AVAILABLE"&&vendors.some(v=>v.approvalStatus!=="APPROVED"&&v.approvalStatus!=="NOT_REQUIRED")){subletStatus=null;conflicts.push("SUBLET_APPROVAL_UNVERIFIED");}
      const supportedDiagnosis=Boolean(diagnosis?.cause.trim()&&((Array.isArray(diagnosis.tests)&&diagnosis.tests.length)||(Array.isArray(diagnosis.evidence)&&diagnosis.evidence.length)));
      const assessment:ReconTrackAssessment={...attestation,expectedPartsWaitBusinessDays,subletStatus,diagnosticCertainty:diagnosis?(diagnosis.uncertainty==="LOW"&&supportedDiagnosis?"CONFIRMED":"UNCERTAIN"):null,estimatedCostCents:estimateCurrent?estimate.totalCents:null,estimatedLaborMinutes:estimateCurrent?estimateLaborMinutes(estimate.lineItems):null,evidenceReferences};
      const decision=assessReconTrack(assessment,{rapidCapCents:settings.rapidCapCents,rapidPartsWaitBusinessDays:settings.rapidPartsBusinessDays},{previousTrack:old?.track,override:request.override?{authorized:isGeneralManager(user),reason:request.reason}:undefined});
      if(request.override&&!decision.exceptionApplied) throw new Error("Full-to-Rapid exception is not available for this evidence and scope.");
      const assessmentJson=toJson({assessment,decision,basis,attestation:{...attestation,actorUserId:user.id,at:now.toISOString(),reason:request.reason,source:"RECON_BOARD"},conflicts});
      const fields={track:decision.track,assessment:assessmentJson,evidenceFingerprint,scopeVersion:basis.scopeVersion,reason:request.reason,source:"RECON_BOARD" as const,version,assessedByUserId:user.id,assessedAt:now};
      const row=await inner.tmsReconTrack.upsert({where:{repairOrderId:order.id},create:{organizationId,locationId:order.locationId,repairOrderId:order.id,...fields},update:fields});
      return {previous:old?{track:old.track,version:old.version,evidenceFingerprint:old.evidenceFingerprint,assessment:old.assessment}:null,result:{repairOrderId:order.id,track:row.track,version:row.version,decision,conflicts,evidenceFingerprint,source:"RECON_BOARD"}};
    });
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
}
