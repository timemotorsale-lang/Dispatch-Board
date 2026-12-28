import { requiresDiagnosticAuthorization } from "@/server/repair-order/diagnostic-authorization";
import { matchesWorkspaceSearch, identitySearch, type workspaceQuery } from "./production-workspace-domain";

export const authorizationPath = "/recon-board/authorizations";
export const authorizationQueues = [
  ["all", "Needs decision"], ["diagnostic", "Diagnostic consent"], ["customer", "Customer estimates"],
  ["inventory", "Inventory estimates"], ["vendor", "Outside vendors"], ["parts", "Parts purchasing"],
  ["recorded", "Recorded decisions"], ["history", "Closed RO history"],
] as const;
export type AuthorizationKind = "diagnostic" | "customer" | "inventory" | "vendor" | "parts";
export type Decision = { status: string; pending: boolean; action: string; step?: "estimate" | "authorization" };

/** Historical decisions describe what was recorded, not present authority. */
export function recordedAuthorizationStatus(disposition:string) {
  const labels:Record<string,string>={ACCEPTED:"Approved",PARTIAL:"Partially approved",DECLINED:"Declined",DEFERRED:"Deferred",REVOKED:"Revoked",EXPIRED:"Expired"};
  return labels[disposition] ?? "Unrecognized recorded decision";
}

/** Counts use exact line keys on this revision; ambiguous legacy evidence is not a count. */
export function authorizationScopeSummary(lineItems:unknown,authorizedLineKeys:unknown,disposition:string) {
  if(!Array.isArray(lineItems)||!Array.isArray(authorizedLineKeys))return null;
  const keys=lineItems.map(line=>line&&typeof line==="object"&&typeof line.key==="string"?line.key:null);
  if(keys.some(key=>!key)||new Set(keys).size!==keys.length||new Set(authorizedLineKeys).size!==authorizedLineKeys.length||authorizedLineKeys.some(key=>typeof key!=="string"||!keys.includes(key)))return null;
  if(!["ACCEPTED","PARTIAL"].includes(disposition)&&authorizedLineKeys.length)return null;
  return {approved:authorizedLineKeys.length,notApproved:keys.length-authorizedLineKeys.length};
}

export function matchesAuthorizationHistoryIdentity(query:string,order:{repairOrderNumber:string;vehicle:{vin:string|null;vinSuffix:string|null}}) {
  const value=query.trim().toUpperCase();
  return Boolean(value&&[order.repairOrderNumber,order.vehicle.vin,order.vehicle.vinSuffix].some(field=>field?.toUpperCase()===value));
}

export function diagnosticDecision(origin:string, source:unknown, concern:string, snapshot:unknown):Decision|null {
  if (origin !== "CUSTOMER_REPAIR" || !requiresDiagnosticAuthorization(source)) return null;
  const s = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
    ? snapshot as Record<string,unknown> : null;
  const current = s && typeof s.consentReference === "string" && typeof s.diagnosticFeeCents === "number" &&
    s.concernSummary === concern;
  return current
    ? {status:"Consent recorded",pending:false,action:"Review consent",step:"authorization"}
    : {status:"Consent required",pending:true,action:"Record diagnostic consent",step:"authorization"};
}

export function estimateDecision(
  estimate: {status:string;expiresAt:Date;authorizations:{repairOrderId:string;disposition:string}[]} | undefined,
  orderId:string, authorizationStage:boolean, vendorActive:boolean, now:Date
):Decision|null {
  if(!estimate) return authorizationStage && !vendorActive
    ? {status:"No estimate recorded",pending:true,action:"Prepare estimate",step:"estimate"}:null;
  const decision = estimate.authorizations[0];
  if (decision && decision.repairOrderId !== orderId)
    return {status:"Authorization association needs review",pending:true,action:"Review authorization",step:"authorization"};
  if (estimate.status === "SUPERSEDED" || estimate.status === "DRAFT")
    return {status:estimate.status === "DRAFT"?"Draft estimate":"Superseded estimate",pending:true,action:"Review estimate",step:"estimate"};
  // An already accepted/declined decision remains recorded even when its original quote deadline passes.
  switch (decision?.disposition) {
    case "ACCEPTED":return {status:"Approved",pending:false,action:"Review authorization",step:"authorization"};
    case "PARTIAL":return {status:"Partially approved",pending:true,action:"Review approved / outstanding scope",step:"authorization"};
    case "DECLINED":return {status:"Declined",pending:false,action:"Review authorization",step:"authorization"};
    case "DEFERRED":return {status:"Deferred",pending:true,action:"Follow up on decision",step:"authorization"};
    case "REVOKED":return {status:"Revoked",pending:true,action:"Review authorization",step:"authorization"};
    case "EXPIRED":return {status:"Expired",pending:true,action:"Review estimate",step:"estimate"};
  }
  if (estimate.status === "EXPIRED" || estimate.expiresAt <= now)
    return {status:"Estimate expired",pending:true,action:"Review estimate",step:"estimate"};
  return {status:"Awaiting approval",pending:true,action:"Review estimate authorization",step:"authorization"};
}

export function vendorDecision(work:{status:string;approvalStatus:string}):Decision|null {
  // A supplement may need a new decision even though the old scope was approved.
  if (work.status === "SUPPLEMENT_NEEDED")
    return {status:"Supplement needs review",pending:true,action:"Review vendor supplement"};
  if (["SCHEDULED","ESTIMATE_NEEDED","CANCELLED","COMPLETED"].includes(work.status)) return null;
  if (work.approvalStatus === "APPROVED") return {status:"Approved",pending:false,action:"Review vendor authorization"};
  if (work.approvalStatus === "DECLINED") return {status:"Declined",pending:false,action:"Review vendor authorization"};
  if (work.approvalStatus === "NOT_REQUIRED") return null;
  if(work.status !== "APPROVAL_NEEDED") return null;
  return {status:work.approvalStatus==="NEEDS_DOCUMENTATION"?"Needs documentation":"Awaiting approval",pending:true,action:"Review vendor authorization"};
}

export function authorizationUrl(query: ReturnType<typeof workspaceQuery>, changes:Partial<ReturnType<typeof workspaceQuery>>={}) {
  const value={...query,...changes}, params=new URLSearchParams();
  if(value.q) params.set("q",value.q);
  if(value.queue!=="all") params.set("queue",value.queue);
  if(value.location) params.set("location",value.location);
  if(value.mine) params.set("mine","1");
  if(value.page>1) params.set("page",String(value.page));
  return authorizationPath+(params.size?"?"+params.toString():"");
}
export function matchesAuthorizationQueue(row:{kind:AuthorizationKind;pending:boolean;historical?:boolean}, key:string) {
  if(row.historical)return key==="history";
  return key==="all"?row.pending:key==="recorded"?!row.pending:row.kind===key&&row.pending;
}
export function filterAuthorizationRows<T extends {kind:AuthorizationKind;pending:boolean;status:string;detail:string;order: Parameters<typeof identitySearch>[0]&{ownerUser:{id:string;name:string}|null}}>(
  rows:T[], query:ReturnType<typeof workspaceQuery>,actorId:string
) {
  return rows.filter(row=>(!query.mine||row.order.ownerUser?.id===actorId) &&
    matchesWorkspaceSearch(query.q,[...identitySearch(row.order),row.status,row.detail]));
}
