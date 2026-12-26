import { Prisma, type TmsReconMilestoneKind } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation, toJson } from "@/server/enterprise-command/aggregate-mutation";
import { EnterpriseCommandConflictError, hashEnterpriseCommand, normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { isGeneralManager } from "@/server/policies/access";
import { evaluateMilestoneAction, isOpenReconMilestone, type ReconMilestoneAction } from "./milestones";
import { canCompleteShopReconStage } from "@/server/shop-recon/policy";
import { getTmsReconReadScope, hasConstrainedReconGrant, tmsReconBoardEnabled } from "./read-service";

export class ReconMilestoneError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}
const actions = ["RECONCILE", "START", "BLOCK", "COMPLETE", "REOPEN", "WAIVE"] as const;
const kinds = ["COSMETIC", "DETAIL"] as const;
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
export function normalizeMilestoneCommand(value: unknown) {
  const raw = asRecord(value);
  if (Object.keys(raw).some(key => !["kind", "action", "expectedVersion", "idempotencyKey", "reason", "requiredScope", "evidenceLinkIds"].includes(key))) throw new ReconMilestoneError("Unexpected milestone field; scope, authorization, and status come from verified records.");
  if (!kinds.includes(raw.kind as TmsReconMilestoneKind) || !actions.includes(raw.action as typeof actions[number])) throw new ReconMilestoneError("Invalid milestone action or kind.");
  if (typeof raw.expectedVersion !== "number" || !Number.isSafeInteger(raw.expectedVersion) || raw.expectedVersion < 0 || typeof raw.idempotencyKey !== "string" || !/^[-\w]{1,120}$/.test(raw.idempotencyKey) || typeof raw.reason !== "string" || !raw.reason.trim() || raw.reason.length > 450) throw new ReconMilestoneError("Reason, valid action key and current milestone version are required.");
  if (raw.requiredScope !== undefined && (typeof raw.requiredScope !== "boolean" || raw.action !== "RECONCILE")) throw new ReconMilestoneError("Scope review is only allowed during reconciliation.");
  const ids = raw.evidenceLinkIds ?? [];
  if (!Array.isArray(ids) || ids.length > 20 || ids.some(id => typeof id !== "string" || !/^[-\w]{1,100}$/.test(id))) throw new ReconMilestoneError("Select up to 20 recorded evidence links.");
  return { kind: raw.kind as TmsReconMilestoneKind, action: raw.action as typeof actions[number], expectedVersion: raw.expectedVersion, idempotencyKey: raw.idempotencyKey, reason: raw.reason.trim(), requiredScope: raw.requiredScope as boolean | undefined, evidenceLinkIds: [...new Set(ids as string[])].sort() };
}

type EstimateEvidence = { id: string; version: number; status: string; lineItems: unknown; authorizations: Array<{ id:string; disposition:string; authorizedLineKeys:unknown }> };
type VendorEvidence = { id:string; workType:string; scope:string; status:string; approvalStatus:string };
function isKindCode(kind: TmsReconMilestoneKind, code: unknown) {
  if (typeof code !== "string") return false;
  // Body labor guide emits explicit BODY_* operation codes. Never infer from free-text descriptions.
  return kind === "COSMETIC" ? code === "BODY" || /^BODY_[A-Z0-9_]+$/.test(code) : ["DETAIL", "DETAILING", "VEHICLE_DETAIL"].includes(code);
}
/** Scope is canonical typed evidence, except an explicit staff no-work review, which cannot negate approved typed work. */
export function resolveMilestoneScope(input:{kind:TmsReconMilestoneKind;origin:"INVENTORY_RECON"|"CUSTOMER_REPAIR";scopeVersion:number;estimate:EstimateEvidence|undefined;vendors:VendorEvidence[];reviewedNotRequired:boolean;priorNotRequired:boolean}) {
  const {kind,origin,scopeVersion,estimate}=input;
  const approval=estimate?.authorizations[0];
  const approved=estimate?.status === "PRESENTED" && (approval?.disposition === "ACCEPTED" || approval?.disposition === "PARTIAL");
  const authorizedKeys=new Set(approved ? stringArray(approval?.authorizedLineKeys) : []);
  const lines=Array.isArray(estimate?.lineItems)?estimate.lineItems.map(asRecord).filter(line=>line.type==="LABOR"&&isKindCode(kind,line.workTypeCode)&&typeof line.key==="string"):[];
  const authorizedLines=lines.filter(line=>authorizedKeys.has(String(line.key))).map(line=>String(line.key)).sort();
  const vendors=input.vendors.filter(v=>v.status!=="CANCELLED" && v.workType===(kind==="COSMETIC"?"BODY_SHOP":"DETAIL"));
  const approvedVendors=vendors.filter(v=>v.approvalStatus==="APPROVED").sort((a,b)=>a.id.localeCompare(b.id));
  const inventoryDetail=origin==="INVENTORY_RECON"&&kind==="DETAIL";
  const typedRequired=lines.length>0||vendors.length>0;
  // All matching lines must have approval (partial means only exact authorized lines). A partial
  // approval with an unauthorized matching line cannot silently start the entire activity.
  const typedAuthorized=typedRequired && lines.length===authorizedLines.length && vendors.length===approvedVendors.length;
  const requiredScope=inventoryDetail||typedRequired?true:approved&&approval?.disposition==="ACCEPTED"&&(input.reviewedNotRequired||input.priorNotRequired)?false:null;
  const authorizedScope=typedRequired ? typedAuthorized : Boolean(inventoryDetail&&approved&&approval?.disposition==="ACCEPTED"&&authorizedKeys.size>0);
  const references=[...(inventoryDetail?["POLICY:INVENTORY_DETAIL"]:[]),...(estimate?[`ESTIMATE:${estimate.id}:v${estimate.version}`]:[]),...(approved&&approval?[`AUTHORIZATION:${approval.id}`]:[]),...authorizedLines.map(key=>`AUTHORIZED_LINE:${key}`),...approvedVendors.map(v=>`APPROVED_VENDOR:${v.id}`)];
  const marker=`SCOPE:${hashEnterpriseCommand({scopeVersion,estimateId:estimate?.id??null,authorizationId:approval?.id??null,disposition:approval?.disposition??null,lines:lines.map(l=>String(l.key)).sort(),authorizedLines, vendors:vendors.map(v=>({id:v.id,scope:v.scope,approval:v.approvalStatus})).sort((a,b)=>a.id.localeCompare(b.id)),inventoryDetail})}`;
  return {requiredScope,authorizedScope,marker,references,approvedVendorId:approvedVendors.length===1?approvedVendors[0].id:null,summary:inventoryDetail?"Inventory detailing policy":typedRequired?`${authorizedLines.length} approved labor line(s), ${approvedVendors.length} approved vendor scope(s)`:requiredScope===false?"No applicable work confirmed on current estimate":"Scope unverified"};
}

export async function commandReconMilestone(actor:AuthenticatedUser|null,repairOrderId:string,value:unknown) {
  if (!actor?.isActive) throw new ReconMilestoneError("Authentication required.",401);
  if (!tmsReconBoardEnabled()) throw new ReconMilestoneError("TMS Recon is disabled.",403);
  const data=normalizeMilestoneCommand(value),now=new Date();
  const scope=await getTmsReconReadScope(actor,now).catch(error=>{
    if(error instanceof Error&&(/Vehicle capability required:|Authentication required/.test(error.message)))throw new ReconMilestoneError("Recon access is required.",403);
    throw error;
  });
  const {user,organizationId,locationIds}=scope;
  return prisma.$transaction(async tx=>{
    const principal=await tx.user.findUnique({where:{id:user.id},select:{isActive:true}});
    if (!principal?.isActive) throw new ReconMilestoneError("Authentication required.",401);
    const order=await tx.repairOrder.findFirst({where:{id:repairOrderId,organizationId,locationId:{in:locationIds},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}}},select:{id:true,origin:true,locationId:true,ownerUserId:true,vehicleId:true,closedAt:true,shopReconLifecycle:{select:{id:true,organizationId:true,locationId:true,scopeVersion:true,operatingState:true,tmsReconMilestones:{where:{kind:data.kind}}}},estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,status:true,lineItems:true,authorizations:{where:{organizationId,repairOrderId},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{id:true,disposition:true,authorizedLineKeys:true}}}},vendorWorks:{where:{organizationId, status:{not:"CANCELLED"}},select:{id:true,workType:true,scope:true,status:true,approvalStatus:true}}}});
    const lifecycle=order?.shopReconLifecycle;
    if(!order||!lifecycle||lifecycle.organizationId!==organizationId||lifecycle.locationId!==order.locationId)throw new ReconMilestoneError("Repair order was not found.",404);
    const old=lifecycle.tmsReconMilestones[0];
    if(old&&(old.organizationId!==organizationId||old.locationId!==order.locationId||old.repairOrderId!==order.id))throw new ReconMilestoneError("Milestone scope requires reconciliation.",409);
    const grants=await tx.vehicleCapabilityGrant.findMany({where:{userId:user.id,organizationId},select:{capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}});
    const allowed=(capability:VehicleCapability)=>!hasConstrainedReconGrant(grants,capability,order.locationId,now)&&evaluateVehicleCapability({actor:user,grants,capability,locationId:order.locationId,now,resourceOwnerUserId:order.ownerUserId}).allowed;
    const canManage=allowed("REPAIR_ORDER_VIEW")&&allowed(order.origin==="INVENTORY_RECON"?"INVENTORY_RECON_MANAGE":"REPAIR_ORDER_MANAGE");
    const canWaive=canManage&&(isGeneralManager(user)||user.roles.includes("Service Department Manager"));
    if(!canManage||(data.action==="WAIVE"&&!canWaive))throw new ReconMilestoneError("Authorized recon milestone management is required.",403);
    const flags=await tx.vehicleOperationsFeatureFlag.findMany({where:{organizationId}});
    if(!evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,order.locationId).executable)throw new ReconMilestoneError("Shop Operations mutations are not enabled.",403);
    const command=normalizeEnterpriseCommand({actorUserId:user.id,organizationId,locationId:order.locationId,domain:"TMS_RECON",subjectType:"MILESTONE",subjectId:`${order.id}:${data.kind}`,commandType:`MILESTONE_${data.action}`,expectedVersion:data.expectedVersion,idempotencyKey:data.idempotencyKey,reason:data.reason,payload:{source:"RECON_BOARD",kind:data.kind,repairOrderId:order.id,requiredScope:data.requiredScope??null,evidenceLinkIds:data.evidenceLinkIds}});
    return executeAggregateMutation(tx,command,"tms-recon.milestone.changed",async(inner,version)=>{
      if(order.closedAt||["CLOSED","CANCELLED"].includes(lifecycle.operatingState))throw new ReconMilestoneError("Milestones can only be managed on an open repair order.",409);
      if((old?.version??0)!==data.expectedVersion)throw new ReconMilestoneError("Milestone changed. Refresh and review.",409);
      const oldRefs=stringArray(old?.evidenceReferences);
      const scopeInput={kind:data.kind,origin:order.origin,scopeVersion:lifecycle.scopeVersion,estimate:order.estimateVersions[0],vendors:order.vendorWorks,reviewedNotRequired:data.requiredScope===false,priorNotRequired:false};
      const currentScope=resolveMilestoneScope(scopeInput);
      const source=old?.status==="NOT_REQUIRED"&&oldRefs.includes(currentScope.marker)?resolveMilestoneScope({...scopeInput,priorNotRequired:true}):currentScope;
      if(data.action==="RECONCILE"&&data.requiredScope!==undefined&&data.requiredScope!==source.requiredScope)throw new ReconMilestoneError("The selected requirement does not match current verified scope.",409);
      const scopeChanged=Boolean(old&&(old.scopeVersion!==lifecycle.scopeVersion||!oldRefs.includes(source.marker)));
      if(data.action==="RECONCILE"&&source.requiredScope===null)throw new ReconMilestoneError("Current scope is unverified. Record the approved work or reviewed no-work scope first.",409);
      if(data.action==="RECONCILE"&&scopeChanged&&source.requiredScope===true&&!source.authorizedScope&&!(data.kind==="DETAIL"&&order.origin==="INVENTORY_RECON"))throw new ReconMilestoneError("Current activity scope is not fully authorized.",409);
      const links=data.evidenceLinkIds.length?await inner.vehicleEvidenceLink.findMany({where:{id:{in:data.evidenceLinkIds},organizationId,vehicleId:order.vehicleId,subjectType:"REPAIR_ORDER",subjectId:order.id,category:{in:["PHOTO","REPAIR","INSPECTION"]},evidenceObject:{organizationId,status:"AVAILABLE",malwareStatus:"CLEAN",accessLevel:"INTERNAL",deletedAt:null}},select:{id:true,createdAt:true,evidenceObject:{select:{createdAt:true,version:true}}}}):[];
      if(data.evidenceLinkIds.length&&(!allowed("VEHICLE_EVIDENCE_VIEW")||links.length!==data.evidenceLinkIds.length))throw new ReconMilestoneError("Evidence must be accessible, clean and linked to this repair order.",400);
      if(data.action==="COMPLETE"&&(!old?.startedAt||!links.some(link=>link.evidenceObject.createdAt>=old.startedAt!&&link.createdAt>=old.startedAt!)))throw new ReconMilestoneError("Attach current completion evidence recorded after starting this activity.",409);
      const currentReferences=[...source.references,source.marker,...links.map(link=>`EVIDENCE_LINK:${link.id}:v${link.evidenceObject.version}`)];
      // No scope evidence can masquerade as completion evidence; the explicit check above is required.
      const decision=evaluateMilestoneAction({kind:data.kind,action:data.action as ReconMilestoneAction,status:old?.status,origin:order.origin,requiredScope:source.requiredScope,authorizedScope:source.authorizedScope,actorCanManage:canManage,actorCanWaive:canWaive,reason:data.reason,evidenceReferences:currentReferences,scopeChanged});
      if(!decision.allowed||!decision.status)throw new ReconMilestoneError(decision.error??"Milestone action refused.",409);
      const attestation=`STAFF_ACTION:${user.id}:${now.toISOString()}`;
      // Preserve previous state/evidence in enterprise audit; current record retains exact scope and applicable evidence.
      const newCycle=decision.status==="REOPENED"&&(data.action==="REOPEN"||scopeChanged);
      const fields={status:decision.status,scopeVersion:lifecycle.scopeVersion,scopeSummary:source.summary,ownerUserId:data.action==="START"?user.id:old?.ownerUserId??order.ownerUserId,evidenceReferences:toJson([...new Set([...(newCycle?[]:oldRefs.filter(ref=>ref.startsWith("EVIDENCE_LINK:"))),...currentReferences,attestation])]),vendorWorkId:source.approvedVendorId,startedAt:newCycle?null:data.action==="START"?now:old?.startedAt??null,finishedAt:newCycle?null:decision.status==="DONE"||decision.status==="WAIVED"?old?.finishedAt??now:old?.finishedAt??null,reason:data.reason,source:"RECON_BOARD" as const,changedByUserId:user.id,changedAt:now,version};
      const row=await inner.tmsReconMilestone.upsert({where:{lifecycleId_kind:{lifecycleId:lifecycle.id,kind:data.kind}},create:{organizationId,locationId:order.locationId,repairOrderId:order.id,lifecycleId:lifecycle.id,kind:data.kind,...fields},update:fields});
      return {previous:old,result:{repairOrderId:order.id,kind:row.kind,status:row.status,version:row.version,scopeVersion:row.scopeVersion,scopeSummary:row.scopeSummary,source:row.source,startedAt:row.startedAt,finishedAt:row.finishedAt}};
    });
  },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}).catch(error=>{
    if(error instanceof EnterpriseCommandConflictError || (error&&typeof error==="object"&&"code" in error&&["P2002","P2034"].includes(String(error.code))))throw new ReconMilestoneError("Milestone changed or action key was reused. Refresh and review.",409);
    throw error;
  });
}



export type MilestoneAcknowledgement={kind:TmsReconMilestoneKind;version:number};
/** A missing applicable row is acknowledged as version 0, not silently treated as completed. */
export function requiredQcAcknowledgements(input:{milestones:Array<{kind:TmsReconMilestoneKind;version:number;status:Parameters<typeof isOpenReconMilestone>[0];scopeVersion:number;evidenceReferences:unknown}>;scopeVersion:number; scopes:Record<TmsReconMilestoneKind, {requiredScope:boolean|null;marker:string}>}):MilestoneAcknowledgement[] {
  return (["COSMETIC","DETAIL"] as const).flatMap(kind=>{
    const row=input.milestones.find(item=>item.kind===kind),scope=input.scopes[kind];
    if(!row)return scope.requiredScope===true?[{kind,version:0}]:[];
    const stale=row.scopeVersion!==input.scopeVersion||!Array.isArray(row.evidenceReferences)||!row.evidenceReferences.includes(scope.marker);
    return isOpenReconMilestone(row.status)||stale?[{kind,version:row.version}]:[];
  });
}
export function exactQcAcknowledgements(required:MilestoneAcknowledgement[], provided:MilestoneAcknowledgement[]) {
  return required.length===provided.length&&required.every(item=>provided.some(ack=>ack.kind===item.kind&&ack.version===item.version));
}

/** Read options without creating any records; same conservative capability checks as the command. */
export async function listReconMilestoneOptions(actor:AuthenticatedUser|null,repairOrderId:string) {
  if(!actor?.isActive)throw new ReconMilestoneError("Authentication required.",401);
  if(!tmsReconBoardEnabled())throw new ReconMilestoneError("TMS Recon is disabled.",403);
  const now=new Date();
  const {user,organizationId,locationIds,grants}=await getTmsReconReadScope(actor,now).catch(error=>{
    if(error instanceof Error&&(/Vehicle capability required:|Authentication required/.test(error.message)))throw new ReconMilestoneError("Recon access is required.",403);
    throw error;
  });
  const order=await prisma.repairOrder.findFirst({where:{id:repairOrderId,organizationId,locationId:{in:locationIds},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}}},select:{id:true,origin:true,locationId:true,ownerUserId:true,vehicleId:true,closedAt:true,shopReconLifecycle:{select:{id:true,scopeVersion:true,organizationId:true,locationId:true,operatingState:true,stage:true,tmsReconMilestones:true}},estimateVersions:{where:{organizationId},orderBy:{version:"desc"},take:1,select:{id:true,version:true,status:true,lineItems:true,authorizations:{where:{organizationId,repairOrderId},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{id:true,disposition:true,authorizedLineKeys:true}}}},vendorWorks:{where:{organizationId,status:{not:"CANCELLED"}},select:{id:true,workType:true,scope:true,status:true,approvalStatus:true}}}});
  const lifecycle=order?.shopReconLifecycle;
  if(!order||!lifecycle||lifecycle.organizationId!==organizationId||lifecycle.locationId!==order.locationId)throw new ReconMilestoneError("Repair order was not found.",404);
  if(lifecycle.tmsReconMilestones.some(row=>row.organizationId!==organizationId||row.locationId!==order.locationId||row.repairOrderId!==order.id))throw new ReconMilestoneError("Milestone scope requires reconciliation.",409);
  const allowed=(capability:VehicleCapability)=>!hasConstrainedReconGrant(grants,capability,order.locationId,now)&&evaluateVehicleCapability({actor:user,grants,capability,locationId:order.locationId,now,resourceOwnerUserId:order.ownerUserId}).allowed;
  const flags=await prisma.vehicleOperationsFeatureFlag.findMany({where:{organizationId}});
  const canManage=allowed("REPAIR_ORDER_VIEW")&&allowed(order.origin==="INVENTORY_RECON"?"INVENTORY_RECON_MANAGE":"REPAIR_ORDER_MANAGE")&&evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,order.locationId).executable&&!order.closedAt&&!["CLOSED","CANCELLED"].includes(lifecycle.operatingState);
  const canWaive=canManage&&(isGeneralManager(user)||user.roles.includes("Service Department Manager"));
  const evidence=canManage&&allowed("VEHICLE_EVIDENCE_VIEW")?await prisma.vehicleEvidenceLink.findMany({where:{organizationId,vehicleId:order.vehicleId,subjectType:"REPAIR_ORDER",subjectId:order.id,category:{in:["PHOTO","REPAIR","INSPECTION"]},evidenceObject:{organizationId,status:"AVAILABLE",malwareStatus:"CLEAN",accessLevel:"INTERNAL",deletedAt:null}},orderBy:[{createdAt:"desc"},{id:"desc"}],take:100,select:{id:true,category:true,createdAt:true,evidenceObject:{select:{fileName:true,createdAt:true}}}}):[];
  const canAcknowledgeQc=order.origin==="INVENTORY_RECON"&&lifecycle.stage==="TECHNICIAN_COMPLETION"&&!order.closedAt&&!["CLOSED","CANCELLED"].includes(lifecycle.operatingState)&&allowed("REPAIR_ORDER_MANAGE")&&allowed("REPAIR_ORDER_VIEW")&&evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,order.locationId).executable&&canCompleteShopReconStage(user,"TECHNICIAN_COMPLETION","INVENTORY_RECON").allowed;
  const qcScopeInput={origin:order.origin,scopeVersion:lifecycle.scopeVersion,estimate:order.estimateVersions[0],vendors:order.vendorWorks,reviewedNotRequired:false,priorNotRequired:false};
  const qcAcknowledgements=canAcknowledgeQc?requiredQcAcknowledgements({milestones:lifecycle.tmsReconMilestones,scopeVersion:lifecycle.scopeVersion,scopes:{COSMETIC:resolveMilestoneScope({...qcScopeInput,kind:"COSMETIC"}),DETAIL:resolveMilestoneScope({...qcScopeInput,kind:"DETAIL"})}}):[];
  return {repairOrderId:order.id,canManage,canWaive,canAcknowledgeQc,qcAcknowledgements,kinds:kinds.map(kind=>{
    const row=lifecycle.tmsReconMilestones.find(item=>item.kind===kind), oldRefs=stringArray(row?.evidenceReferences);
    if(!canManage)return {kind,version:row?.version??0,status:row?.status??null,scopeSummary:null,scopeChanged:false,requiredScope:null,canReviewNotRequired:false,actions:[] as string[],evidenceOptions:[] as Array<{id:string;label:string;category:string;recordedAt:string}>};
    const input={kind,origin:order.origin,scopeVersion:lifecycle.scopeVersion,estimate:order.estimateVersions[0],vendors:order.vendorWorks,reviewedNotRequired:false,priorNotRequired:false};
    const currentScope=resolveMilestoneScope(input);
    const source=row?.status==="NOT_REQUIRED"&&oldRefs.includes(currentScope.marker)?resolveMilestoneScope({...input,priorNotRequired:true}):currentScope;
    const canReviewNotRequired=source.requiredScope===null&&resolveMilestoneScope({...input,reviewedNotRequired:true}).requiredScope===false;
    const scopeChanged=Boolean(row&&(row.scopeVersion!==lifecycle.scopeVersion||!oldRefs.includes(source.marker)));
    const evidenceOptions=evidence.filter(link=>Boolean(row?.startedAt&&link.createdAt>=row.startedAt&&link.evidenceObject.createdAt>=row.startedAt)).map(link=>({id:link.id,label:link.evidenceObject.fileName,category:link.category,recordedAt:link.evidenceObject.createdAt.toISOString()}));
    const permittedActions=actions.filter(action=>{
      if(action==="COMPLETE"&&!evidenceOptions.length)return false;
      if(action==="RECONCILE"&&source.requiredScope===null&&!canReviewNotRequired)return false;
      if(action==="RECONCILE"&&scopeChanged&&source.requiredScope===true&&!source.authorizedScope&&!(kind==="DETAIL"&&order.origin==="INVENTORY_RECON"))return false;
      return evaluateMilestoneAction({kind,action,status:row?.status,origin:order.origin,requiredScope:action==="RECONCILE"&&canReviewNotRequired?false:source.requiredScope,authorizedScope:source.authorizedScope,actorCanManage:canManage,actorCanWaive:canWaive,reason:"Read-only option preview",evidenceReferences:[...source.references,source.marker],scopeChanged}).allowed;
    });
    return {kind,version:row?.version??0,status:row?.status??null,scopeSummary:row?.scopeSummary??source.summary,scopeChanged,requiredScope:source.requiredScope,canReviewNotRequired,actions:permittedActions,evidenceOptions};
  })};
}
