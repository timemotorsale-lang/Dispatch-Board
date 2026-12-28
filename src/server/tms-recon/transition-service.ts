import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { EnterpriseCommandConflictError, normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { SHOP_RECON_STAGES, type ShopReconStageCode } from "@/server/shop-recon/foundation";
import { canCompleteShopReconStage, inventoryShopStageCapability, normalizeShopReconTransition } from "@/server/shop-recon/policy";
import { completeShopReconStage } from "@/server/shop-recon/service";
import { createShopReconLifecycleRepository } from "@/server/shop-recon/repository";
import { exactQcAcknowledgements, requiredQcAcknowledgements, resolveMilestoneScope, type MilestoneAcknowledgement } from "./milestone-service";
export { exactQcAcknowledgements, requiredQcAcknowledgements } from "./milestone-service";
import { columnForStage, normalizeReconBoardQuery } from "./projection";
import { getTmsReconReadScope, hasConstrainedReconGrant, tmsReconBoardEnabled } from "./read-service";

export class ReconTransitionError extends Error {
  constructor(message: string, public readonly status: number, public readonly resolutionHref?: string) { super(message); }
}

function safeReturnTo(value: unknown) {
  if (typeof value !== "string" || value.length > 2000 || !/^\/recon-board(?:\/search)?(?:\?|$)/.test(value)) return "/recon-board";
  const url = new URL(value, "https://dispatch.invalid");
  if (!["/recon-board","/recon-board/search"].includes(url.pathname) || url.hash) return "/recon-board";
  const raw = Object.fromEntries(url.searchParams);
  const query = normalizeReconBoardQuery(raw);
  const params = new URLSearchParams();
  for (const [key, entry] of Object.entries(query)) if (entry !== undefined) params.set(key, entry === true ? "1" : String(entry));
  if (/^[1-9][0-9]{0,5}$/.test(raw.page ?? "")) params.set("page", raw.page);
  if (raw.view === "list") params.set("view","list");
  return `${url.pathname}${params.size ? `?${params}` : ""}`;
}

export function normalizeReconTransition(value: unknown) {
  const invalid = (message: string): never => { throw new ReconTransitionError(message, 400); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("A stage transition request is required.");
  const raw = value as Record<string,unknown>;
  if (Object.keys(raw).some(key => !["expectedVersion","fromStage","toStage","toColumn","idempotencyKey","reason","returnTo","milestoneAcknowledgements"].includes(key))) return invalid("Unexpected transition fields. Evidence and overrides must be handled in the Classic workflow.");
  const fromIndex = SHOP_RECON_STAGES.findIndex(stage => stage.code === raw.fromStage);
  const fromStage = SHOP_RECON_STAGES[fromIndex]?.code;
  const toStage = SHOP_RECON_STAGES[Math.min(fromIndex + 1, SHOP_RECON_STAGES.length - 1)]?.code;
  if (!fromStage || !toStage || raw.toStage !== toStage || raw.toColumn !== columnForStage(toStage)) return invalid("Complete only the current canonical stage; the destination must be its exact next stage and column.");
  const expectedVersion = raw.expectedVersion;
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return invalid("A current lifecycle version is required.");
  if (typeof raw.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(raw.idempotencyKey)) return invalid("A valid action idempotency key is required.");
  if (raw.reason !== undefined && (typeof raw.reason !== "string" || raw.reason.length > 450)) return invalid("Reason must be text of at most 450 characters.");
  const acks=raw.milestoneAcknowledgements??[];
  if(!Array.isArray(acks)||acks.length>2||acks.some(item=>!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).some(key=>!["kind","version"].includes(key))||!["COSMETIC","DETAIL"].includes(item.kind)||typeof item.version!=="number"||!Number.isSafeInteger(item.version)||item.version<0)||new Set(acks.map(item=>item.kind)).size!==acks.length)return invalid("Valid exact milestone versions are required for QC acknowledgement.");
  const milestoneAcknowledgements=(acks as MilestoneAcknowledgement[]).map(item=>({kind:item.kind,version:item.version})).sort((a,b)=>a.kind.localeCompare(b.kind));
  if(milestoneAcknowledgements.length&&(fromStage!=="TECHNICIAN_COMPLETION"||toStage!=="QUALITY_CONTROL_ROAD_TEST"))return invalid("Milestone acknowledgements are only accepted when moving into QC.");
  const reason=typeof raw.reason==="string"&&raw.reason.trim()?raw.reason.trim():"Complete current stage.";
  if(reason.includes("[QC open:"))return invalid("Reason contains a reserved acknowledgement marker.");
  if(milestoneAcknowledgements.length&&(!(typeof raw.reason==="string"&&raw.reason.trim())||reason.length>400))return invalid("QC acknowledgement requires an explicit reason of at most 400 characters.");
  // Include the exact acknowledgement in the existing canonical reason envelope, so the
  // durable request hash and audit distinguish a changed acknowledgement on a replay.
  const acknowledgementSuffix=milestoneAcknowledgements.length?` [QC open: ${milestoneAcknowledgements.map(item=>`${item.kind}@${item.version}`).join(",")}]`:"";
  return {expectedVersion,fromStage,toStage,toColumn:columnForStage(toStage),idempotencyKey:`tms-recon:${raw.idempotencyKey}`,reason:`TMS Recon: ${reason}${acknowledgementSuffix}`,returnTo:safeReturnTo(raw.returnTo),milestoneAcknowledgements};
}

function stageCapability(origin:string,stage:ShopReconStageCode) {
  return origin === "INVENTORY_RECON" ? inventoryShopStageCapability(stage) ?? "REPAIR_ORDER_MANAGE" : "REPAIR_ORDER_MANAGE";
}

function knownGateFailure(error:unknown, resolutionHref:string): never {
  if (error instanceof EnterpriseCommandConflictError || (error && typeof error === "object" && "code" in error && ["P2034","P2002"].includes(String(error.code)))) throw new ReconTransitionError("The card has changed or the action key was already used. Refresh and review the current stage.",409,resolutionHref);
  if (error instanceof Error) {
    const message=error.message;
    if (/^Vehicle capability required:|^Shop Operations mutations are not enabled\./.test(message)) throw new ReconTransitionError("You are not authorized to complete this stage.",403);
    if (/^Save the current stage before completing it\.$|^Publish operational evidence from the latest saved draft before completing this stage\.$|^Stage completion blocked:|^Failed or incomplete QC cannot be overridden\.|^Shop exit cannot close until the physical custody handoff is published\./.test(message)) throw new ReconTransitionError(message,409,resolutionHref);
  }
  throw error;
}

type CanonicalResult = { lifecycleVersion:number;fromStage:ShopReconStageCode;toStage:ShopReconStageCode;operatingState:string;targetAt:string };
function resultOf(value:unknown):CanonicalResult | null {
  if (!value || typeof value!=="object" || Array.isArray(value)) return null;
  const result=value as Record<string,unknown>;
  if (typeof result.lifecycleVersion!=="number" || typeof result.operatingState!=="string" || typeof result.targetAt!=="string" || !SHOP_RECON_STAGES.some(stage=>stage.code===result.fromStage) || !SHOP_RECON_STAGES.some(stage=>stage.code===result.toStage)) return null;
  return {lifecycleVersion:result.lifecycleVersion,fromStage:result.fromStage as ShopReconStageCode,toStage:result.toStage as ShopReconStageCode,operatingState:result.operatingState,targetAt:result.targetAt};
}

export async function transitionTmsReconCard(actor:AuthenticatedUser|null, repairOrderId:string, value:unknown) {
  if (!actor?.isActive) throw new ReconTransitionError("Authentication required.",401);
  if (!tmsReconBoardEnabled()) throw new ReconTransitionError("TMS Recon workspace is disabled.",403);
  const data=normalizeReconTransition(value), now=new Date();
  const {user,grants,organizationId,locationIds}=await getTmsReconReadScope(actor,now).catch(error=>{
    if (error instanceof Error && (error.message.startsWith("Vehicle capability required:") || error.message==="Authentication required.")) throw new ReconTransitionError("You are not authorized to access this workspace.",403);
    throw error;
  });
  const order=await prisma.repairOrder.findFirst({where:{id:repairOrderId,organizationId,locationId:{in:locationIds},vehicle:{organizationId},serviceVisit:{organizationId,locationId:{in:locationIds}}},select:{id:true,locationId:true,origin:true,closedAt:true,shopReconLifecycle:{select:{organizationId:true,locationId:true,stage:true,version:true,operatingState:true}}}});
  if (!order || (order.shopReconLifecycle && (order.shopReconLifecycle.organizationId!==organizationId || order.shopReconLifecycle.locationId!==order.locationId))) throw new ReconTransitionError("Repair order was not found.",404);
  const lane=order.origin === "INVENTORY_RECON" ? "INVENTORY_RECON" : "CUSTOMER_REPAIR";
  const capability=stageCapability(order.origin,data.fromStage);
  if (hasConstrainedReconGrant(grants,capability,order.locationId,now) || !evaluateVehicleCapability({actor:user,grants,locationId:order.locationId,capability,now}).allowed || !canCompleteShopReconStage(user,data.fromStage,lane).allowed) throw new ReconTransitionError("You are not authorized to complete this stage.",403);
  const flags=await createEnterpriseCommandRepository().listFeatureFlags(organizationId);
  if (!evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,order.locationId).executable) throw new ReconTransitionError("Shop Operations mutations are not enabled.",403);
  const resolutionHref=`/vehicles/shop-recon/${encodeURIComponent(order.id)}?${new URLSearchParams({view:"lifecycle",returnTo:data.returnTo,returnLabel:"Back to TMS Recon"})}`;
  if(data.milestoneAcknowledgements.length&&order.origin!=="INVENTORY_RECON")throw new ReconTransitionError("QC milestone acknowledgements apply only to inventory recon.",400,resolutionHref);
  const canonicalInput=normalizeShopReconTransition({toStage:data.toStage,expectedVersion:data.expectedVersion,idempotencyKey:data.idempotencyKey,reason:data.reason,facts:{},overrideId:null});
  // Canonical ledger uniquely identifies the command. Replaying an already committed action
  // does not require authority for the *new* stage and never invokes a second mutation.
  const prior=await prisma.enterpriseCommandLedger.findUnique({where:{organizationId_domain_commandType_idempotencyKey:{organizationId,domain:"SHOP_RECON",commandType:"COMPLETE_STAGE",idempotencyKey:data.idempotencyKey}},select:{actorUserId:true,subjectId:true,subjectType:true,locationId:true,expectedVersion:true,resultingVersion:true,resultSnapshot:true,requestHash:true,status:true}});
  if (prior) {
    // Mirror the canonical service's exact command envelope (including repairOrderId).
    const command={actorUserId:user.id,commandType:"COMPLETE_STAGE",expectedVersion:data.expectedVersion,idempotencyKey:data.idempotencyKey,locationId:order.locationId,organizationId,payload:canonicalInput,reason:data.reason,repairOrderId:order.id,domain:"SHOP_RECON",subjectType:"SHOP_RECON_LIFECYCLE",subjectId:order.id};
    const result=resultOf(prior.resultSnapshot);
    if (prior.status!=="SUCCEEDED" || prior.actorUserId!==user.id || prior.subjectId!==order.id || prior.subjectType!=="SHOP_RECON_LIFECYCLE" || prior.locationId!==order.locationId || prior.expectedVersion!==data.expectedVersion || prior.requestHash!==normalizeEnterpriseCommand(command).requestHash || !result || result.fromStage!==data.fromStage || result.toStage!==data.toStage || prior.resultingVersion!==result.lifecycleVersion) throw new ReconTransitionError("Action key was already used for a different request. Refresh and review the current stage.",409,resolutionHref);
    return {ok:true as const,duplicate:true,version:result.lifecycleVersion,result};
  }
  const lifecycle=order.shopReconLifecycle;
  if (order.closedAt || !lifecycle || ["CANCELLED","CLOSED"].includes(lifecycle.operatingState)) throw new ReconTransitionError("This order has no active saved lifecycle stage to complete.",409,resolutionHref);
  if (lifecycle.version!==data.expectedVersion || lifecycle.stage!==data.fromStage) throw new ReconTransitionError("The card has changed. Refresh and review the current stage before trying again.",409,resolutionHref);
  try {
    const repository=createShopReconLifecycleRepository(undefined,async(tx,context)=>{
      const metadata={source:"RECON_BOARD",milestoneAcknowledgements:data.milestoneAcknowledgements};
      if(context.origin!=="INVENTORY_RECON"||context.toStage!=="QUALITY_CONTROL_ROAD_TEST"||context.fromStage!=="TECHNICIAN_COMPLETION")return metadata;
      const milestones=await tx.tmsReconMilestone.findMany({where:{lifecycleId:context.lifecycleId},select:{kind:true,status:true,version:true,organizationId:true,locationId:true,repairOrderId:true,scopeVersion:true,evidenceReferences:true}});
      if(context.organizationId!==organizationId||context.locationId!==order.locationId||context.repairOrderId!==order.id||milestones.some(row=>row.organizationId!==organizationId||row.locationId!==order.locationId||row.repairOrderId!==order.id))throw new ReconTransitionError("Milestone scope is not verified. Refresh and reconcile before moving into QC.",409,resolutionHref);
      const estimate=await tx.repairEstimateVersion.findFirst({where:{organizationId,repairOrderId:order.id},orderBy:{version:"desc"},select:{id:true,version:true,status:true,lineItems:true,authorizations:{where:{organizationId,repairOrderId:order.id},orderBy:[{decidedAt:"desc"},{id:"desc"}],take:1,select:{id:true,disposition:true,authorizedLineKeys:true}}}});
      const vendors=await tx.repairVendorWork.findMany({where:{organizationId,repairOrderId:order.id,status:{not:"CANCELLED"}},select:{id:true,workType:true,scope:true,status:true,approvalStatus:true}});
      const sourceInput={origin:context.origin,scopeVersion:context.scopeVersion,estimate:estimate??undefined,vendors,reviewedNotRequired:false,priorNotRequired:false};
      const required=requiredQcAcknowledgements({milestones,scopeVersion:context.scopeVersion,scopes:{COSMETIC:resolveMilestoneScope({...sourceInput,kind:"COSMETIC"}),DETAIL:resolveMilestoneScope({...sourceInput,kind:"DETAIL"})}});
      if(!exactQcAcknowledgements(required,data.milestoneAcknowledgements))throw new ReconTransitionError(`Open milestones changed or require acknowledgement: ${required.map(item=>`${item.kind} v${item.version}`).join(", ")||"none"}. Refresh and review before moving into QC.`,409,resolutionHref);
      return metadata;
    });
    const completed=await completeShopReconStage(user,order.id,canonicalInput,{repository});
    return {ok:true as const,duplicate:completed.duplicate,version:completed.version,result:resultOf(completed.result)};
  } catch (error) { return knownGateFailure(error,resolutionHref); }
}
