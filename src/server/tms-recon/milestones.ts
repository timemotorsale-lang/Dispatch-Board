import type { TmsReconMilestoneKind, TmsReconMilestoneStatus, TmsReconEventSource } from "@prisma/client";

export const RECON_MILESTONE_ACTIONS=["RECONCILE","START","BLOCK","COMPLETE","REOPEN","WAIVE","SKIP_CLASSIC"] as const;
export type ReconMilestoneAction = typeof RECON_MILESTONE_ACTIONS[number];
export type ReconMilestoneInput = {
  kind:TmsReconMilestoneKind;
  status?:TmsReconMilestoneStatus|null;
  action:ReconMilestoneAction;
  origin:"INVENTORY_RECON"|"CUSTOMER_REPAIR";
  /** Explicit verified scope. Inventory detail is required by policy. */
  requiredScope:boolean|null;
  /** Server-confirmed current authorization for this activity, never a staff checkbox. */
  authorizedScope:boolean;
  actorCanManage:boolean;
  actorCanWaive:boolean;
  reason:string;
  evidenceReferences:string[];
  scopeChanged?:boolean;
  /** Only true for a real, verified canonical physical Classic exit event. */
  classicExitConfirmed?:boolean;
};
export type ReconMilestoneDecision={allowed:boolean;status:TmsReconMilestoneStatus|null;error:string|null};
const OPEN_STATES=new Set<TmsReconMilestoneStatus>(["REQUIRED","IN_PROGRESS","BLOCKED","REOPENED"]);
const RESOLVED_STATES=new Set<TmsReconMilestoneStatus>(["DONE","WAIVED","SKIPPED_CLASSIC"]);
export function isOpenReconMilestone(status:TmsReconMilestoneStatus):boolean {return OPEN_STATES.has(status);}
const evidencePresent=(refs:unknown)=>Array.isArray(refs)&&refs.some(ref=>typeof ref==="string"&&ref.trim().length>0);
function reasonPresent(reason:unknown){return typeof reason==="string"&&Boolean(reason.trim());}

/** Pure decisions for independent activity; no canonical QC, release, or stage approval. */
export function evaluateMilestoneAction(input:ReconMilestoneInput):ReconMilestoneDecision {
  const status=input.status??null;
  const allow=(next:TmsReconMilestoneStatus|null):ReconMilestoneDecision=>({allowed:true,status:next,error:null});
  const refuse=(error:string):ReconMilestoneDecision=>({allowed:false,status,error});
  if (!RECON_MILESTONE_ACTIONS.includes(input.action)) return refuse("Unknown milestone action.");
  if (input.action === "SKIP_CLASSIC") {
    // This action is system reconciliation only. Its caller must verify the event
    // directly from canonical records and use the original event's actor and time.
    if (!input.classicExitConfirmed || !status || !OPEN_STATES.has(status) || !evidencePresent(input.evidenceReferences) || !reasonPresent(input.reason)) return refuse("A verified physical Classic exit is required to mark an open milestone skipped.");
    return allow("SKIPPED_CLASSIC");
  }
  if (!input.actorCanManage) return refuse("Milestone management authority is required.");
  if (!reasonPresent(input.reason)) return refuse("Record the reason for this milestone action.");
  const required=input.kind==="DETAIL"&&input.origin==="INVENTORY_RECON"?true:input.requiredScope;
  if (input.action === "RECONCILE") {
    if (required===null) return status?allow(status):refuse("Milestone requirement is not verified.");
    if (!evidencePresent(input.evidenceReferences)) return refuse("Verified scope evidence is required.");
    if (!status) {
      if (required && !(input.kind==="DETAIL"&&input.origin==="INVENTORY_RECON") && !input.authorizedScope) return refuse("This activity requires an approved scope.");
      return allow(required?"REQUIRED":"NOT_REQUIRED");
    }
    // A changed scope does not silently resolve an open activity or erase a past
    // completion. Keep it visible; reopen required work for evidence/authorization.
    if (input.scopeChanged && required) return allow("REOPENED");
    if (required && status==="NOT_REQUIRED") {
      if (!input.authorizedScope && !(input.kind==="DETAIL"&&input.origin==="INVENTORY_RECON")) return refuse("This activity requires an approved scope.");
      return allow("REQUIRED");
    }
    return allow(status);
  }
  if (!status) return refuse("Record the verified milestone requirement first.");
  if (input.scopeChanged && input.action!=="REOPEN") return refuse("The approved scope has changed; reopen and review this milestone first.");
  if (input.action === "WAIVE") {
    if (!input.actorCanWaive) return refuse("Authorized manager waiver required.");
    if (!OPEN_STATES.has(status)) return refuse("Only an open milestone may be waived.");
    if (!evidencePresent(input.evidenceReferences)) return refuse("Record the scope or supporting evidence for this waiver.");
    return allow("WAIVED");
  }
  if (input.action === "REOPEN") {
    if ((!RESOLVED_STATES.has(status)&&!OPEN_STATES.has(status)&&status!=="NOT_REQUIRED") || required!==true) return refuse("Reopening requires a verified required activity.");
    if (!evidencePresent(input.evidenceReferences)) return refuse("Record the scope change or defect evidence for reopening.");
    return allow("REOPENED");
  }
  if (input.action === "BLOCK") return OPEN_STATES.has(status) ? allow("BLOCKED") : refuse("Only an open milestone may be blocked.");
  if (required!==true || !input.authorizedScope) return refuse("Current approved scope is required before starting or completing work.");
  if (input.action === "START") return ["REQUIRED","BLOCKED","REOPENED"].includes(status) ? allow("IN_PROGRESS") : refuse("Start requires a required, blocked, or reopened milestone.");
  if (input.action === "COMPLETE") {
    if (status!=="IN_PROGRESS") return refuse("Start the milestone before recording completion.");
    if (!evidencePresent(input.evidenceReferences)) return refuse("Verified completion evidence is required.");
    return allow("DONE");
  }
  return refuse("Unknown milestone action.");
}

export type ReconClassicExit={id:string;source:TmsReconEventSource;confirmedExit:boolean};
/** Read-side indication only: audit persistence is a separate explicit command. */
export function projectClassicSkippedMilestone(status:TmsReconMilestoneStatus,exit:ReconClassicExit|null|undefined):TmsReconMilestoneStatus {
  return exit?.confirmedExit&&exit.source==="CLASSIC"&&Boolean(exit.id)&&OPEN_STATES.has(status)?"SKIPPED_CLASSIC":status;
}
