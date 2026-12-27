import { waitingJobPartsReady } from "@/lib/repair-job-parts-readiness";

export const dispatchQueues = [["all","All jobs"],["ready","Ready queue"],["assigned","Assigned / active"],["waiting","Waiting / blocked"],["qc","Quality review"]] as const;
export const vendorQueues = [["all","All open work"],["planned","Planned transport"],["estimate","Inspection / estimate"],["approval","Approval"],["parts","Waiting on parts"],["repair","Repair at vendor"],["return","Return / QC"],["history","History"]] as const;
export type WorkspaceParams = Record<string, string | string[] | undefined>;
export function workspaceQuery(params: WorkspaceParams, queues: readonly (readonly [string,string])[], locations: string[]) {
  const field=(name:string)=>typeof params[name]==="string"?(params[name] as string).trim():"";
  const rawPage=Number(field("page"));
  return { q:field("q").slice(0,120), queue:queues.some(([key])=>key===field("queue"))?field("queue"):"all",
    location:locations.includes(field("location"))?field("location"):"", mine:field("mine")==="1",
    page:Number.isSafeInteger(rawPage)&&rawPage>0?rawPage:1, work:field("work").slice(0,160) };
}
export function matchesWorkspaceSearch(query:string, values:(string|null|undefined)[]) {
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(word=>values.join(" ").toLowerCase().includes(word));
}
type DispatchJob=Parameters<typeof waitingJobPartsReady>[0]&{status:string;dispatches:{status:string;locationId:string}[];repairOrder:{locationId:string};_count:{dispatches:number}};
export function dispatchQueue(job:DispatchJob) {
  if(job.status==="READY_FOR_QC")return "qc";
  const same=job.dispatches.filter(d=>d.locationId===job.repairOrder.locationId);
  if(job._count.dispatches!==same.length||same.length>1)return "waiting";
  if(same.length===1)return "assigned";
  if(job.executionBlockerReason)return "waiting";
  if(job.status==="READY_FOR_REPAIR"||(job.status==="WAITING_PARTS"&&waitingJobPartsReady(job)))return "ready";
  return "waiting";
}
export function vendorQueue(work:{status:string;sentAt:Date|null;returnedAt:Date|null;plannedOutsideVendor:boolean;repairOrder:{closedAt:Date|null}}) {
  if(work.repairOrder.closedAt||["COMPLETED","CANCELLED"].includes(work.status))return "history";
  if(work.status==="SCHEDULED")return "planned";
  if(work.status==="ESTIMATE_NEEDED")return "estimate";
  if(["APPROVAL_NEEDED","SUPPLEMENT_NEEDED"].includes(work.status))return "approval";
  if(work.status==="WAITING_PARTS")return "parts";
  if(work.status==="AT_VENDOR")return "repair";
  return "return";
}
export function receiptLabel(work:{sentAt:Date|null;returnedAt:Date|null;plannedOutsideVendor:boolean}) {
  if(work.returnedAt)return "Dealership return recorded";
  if(work.sentAt)return work.plannedOutsideVendor?"Vendor receipt recorded":"Vendor handoff recorded";
  return "Vendor receipt not recorded";
}
