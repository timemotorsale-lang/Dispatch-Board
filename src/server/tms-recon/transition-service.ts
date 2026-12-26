import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { EnterpriseCommandConflictError, normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { SHOP_RECON_STAGES, type ShopReconStageCode } from "@/server/shop-recon/foundation";
import { canCompleteShopReconStage, inventoryShopStageCapability, normalizeShopReconTransition } from "@/server/shop-recon/policy";
import { completeShopReconStage } from "@/server/shop-recon/service";
import { columnForStage, normalizeReconBoardQuery } from "./projection";
import { getTmsReconReadScope, hasConstrainedReconGrant, tmsReconBoardEnabled } from "./read-service";

export class ReconTransitionError extends Error {
  constructor(message: string, public readonly status: number, public readonly resolutionHref?: string) { super(message); }
}

function safeReturnTo(value: unknown) {
  if (typeof value !== "string" || value.length > 2000 || !/^\/recon-board(?:\?|$)/.test(value)) return "/recon-board";
  const url = new URL(value, "https://dispatch.invalid");
  if (url.pathname !== "/recon-board" || url.hash) return "/recon-board";
  const raw = Object.fromEntries(url.searchParams);
  const query = normalizeReconBoardQuery(raw);
  const params = new URLSearchParams();
  for (const [key, entry] of Object.entries(query)) if (entry !== undefined) params.set(key, entry === true ? "1" : String(entry));
  if (/^[1-9][0-9]{0,5}$/.test(raw.page ?? "")) params.set("page", raw.page);
  if (raw.view === "list") params.set("view","list");
  return `/recon-board${params.size ? `?${params}` : ""}`;
}

export function normalizeReconTransition(value: unknown) {
  const invalid = (message: string): never => { throw new ReconTransitionError(message, 400); };
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid("A stage transition request is required.");
  const raw = value as Record<string,unknown>;
  if (Object.keys(raw).some(key => !["expectedVersion","fromStage","toStage","toColumn","idempotencyKey","reason","returnTo"].includes(key))) return invalid("Unexpected transition fields. Evidence and overrides must be handled in the Classic workflow.");
  const fromIndex = SHOP_RECON_STAGES.findIndex(stage => stage.code === raw.fromStage);
  const fromStage = SHOP_RECON_STAGES[fromIndex]?.code;
  const toStage = SHOP_RECON_STAGES[Math.min(fromIndex + 1, SHOP_RECON_STAGES.length - 1)]?.code;
  if (!fromStage || !toStage || raw.toStage !== toStage || raw.toColumn !== columnForStage(toStage)) return invalid("Complete only the current canonical stage; the destination must be its exact next stage and column.");
  const expectedVersion = raw.expectedVersion;
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return invalid("A current lifecycle version is required.");
  if (typeof raw.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(raw.idempotencyKey)) return invalid("A valid action idempotency key is required.");
  if (raw.reason !== undefined && (typeof raw.reason !== "string" || raw.reason.length > 450)) return invalid("Reason must be text of at most 450 characters.");
  return {expectedVersion,fromStage,toStage,toColumn:columnForStage(toStage),idempotencyKey:`tms-recon:${raw.idempotencyKey}`,reason:`TMS Recon: ${typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : "Complete current stage."}`,returnTo:safeReturnTo(raw.returnTo)};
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
    const completed=await completeShopReconStage(user,order.id,canonicalInput);
    return {ok:true as const,duplicate:completed.duplicate,version:completed.version,result:resultOf(completed.result)};
  } catch (error) { return knownGateFailure(error,resolutionHref); }
}
