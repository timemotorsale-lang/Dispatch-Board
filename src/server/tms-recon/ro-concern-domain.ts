export const CONCERN_REGISTER_SUBJECT = "REPAIR_CONCERN_REGISTER";
export const CONCERN_REGISTER_COMMAND = "UPDATE_RO_CONCERN_REGISTER";
export const CONCERN_LIMIT = 200;

export type ConcernSource = "INTAKE" | "ADDITIONAL_INTAKE" | "REPORTED" | "PRIOR_RECOMMENDATION";
export type ConcernRecord = {
  id: string; description: string; source: ConcernSource; reportedAt: string; reportedBy: string;
  ownerId: string; ownerName: string; reviewDate: string | null; note: string; workState: "REPORTED" | "DIAGNOSING";
  diagnosisId: string | null; estimateId: string | null; lineKey: string | null;
  prior: { orderId: string; orderNumber: string; estimateId: string; authorizationId: string; lineKey: string } | null;
};
export type ConcernSnapshot = { orderId: string; visitId: string; vehicleId: string; customerId: string | null; records: ConcernRecord[] };
type EstimateEvidence = { id: string; organizationId: string; repairOrderId: string; version: number; status: string; lineItems: unknown; presentedAt?: Date; expiresAt?: Date; authorizations: { id: string; organizationId: string; repairOrderId: string; estimateVersionId: string; disposition: string; authorizedLineKeys: unknown; decidedAt: Date; createdAt: Date }[] };
type JobEvidence = { id: string; organizationId: string; repairOrderId: string; estimateVersionId: string; authorizationId: string; authorizedLineKey: string; status: string; qcPassedAt: Date | null; qcFailedAt: Date | null };
export type ScopeEvidence = { id: string; organizationId: string; estimateVersions: EstimateEvidence[]; repairJobs: JobEvidence[] };
export type EstimateItem = { key: string; description: string; type: string };

const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
export function estimateItems(value: unknown): EstimateItem[] {
  if (!Array.isArray(value)) return [];
  const items: EstimateItem[] = [];
  const keys = new Set<string>();
  for (const item of value) {
    const row = object(item);
    if (!row || typeof row.key !== "string" || !row.key || typeof row.description !== "string" || !row.description.trim() || typeof row.type !== "string" || keys.has(row.key)) return [];
    keys.add(row.key);
    items.push({ key: row.key, description: row.description, type: row.type });
  }
  return items;
}
export function latestEstimate(order: ScopeEvidence) {
  return [...order.estimateVersions].filter(e => e.organizationId === order.organizationId && e.repairOrderId === order.id).sort((a,b) => b.version-a.version)[0];
}
export function decisionFor(order: ScopeEvidence, estimate: EstimateEvidence) {
  const all = [...estimate.authorizations].filter(a => a.organizationId === order.organizationId && a.repairOrderId === order.id && a.estimateVersionId === estimate.id);
  if (all.length !== estimate.authorizations.length) return null;
  const sorted = all.sort((a,b) => +b.createdAt - +a.createdAt || +b.decidedAt - +a.decidedAt);
  const latest = sorted[0];
  if (!latest || sorted.some(a => a.id !== latest.id && +a.createdAt === +latest.createdAt && +a.decidedAt === +latest.decidedAt)) return null;
  const keys = latest.authorizedLineKeys;
  const items = estimateItems(estimate.lineItems);
  if (!Array.isArray(keys) || keys.some(k => typeof k !== "string" || !items.some(item => item.key === k)) || new Set(keys).size !== keys.length) return null;
  if (latest.disposition === "ACCEPTED" && (!items.length || keys.length !== items.length)) return null;
  if (latest.disposition === "PARTIAL" && (!keys.length || keys.length >= items.length)) return null;
  if (["DECLINED","DEFERRED"].includes(latest.disposition)&&keys.length) return null;
  if (estimate.presentedAt && latest.decidedAt < estimate.presentedAt) return null;
  if (["ACCEPTED","PARTIAL"].includes(latest.disposition)&&estimate.expiresAt&&latest.decidedAt>estimate.expiresAt) return null;
  return { ...latest, keys: keys as string[] };
}
export function linkedConcernJob(order: ScopeEvidence, record: Pick<ConcernRecord,"estimateId"|"lineKey">) {
  if (!record.estimateId || !record.lineKey) return null;
  const estimate = order.estimateVersions.find(e=>e.id===record.estimateId&&e.organizationId===order.organizationId&&e.repairOrderId===order.id);
  if(!estimate||!estimateItems(estimate.lineItems).some(item=>item.key===record.lineKey))return null;
  const decision=decisionFor(order,estimate);
  if(!decision||!["ACCEPTED","PARTIAL"].includes(decision.disposition)||!decision.keys.includes(record.lineKey))return null;
  const jobs=order.repairJobs.filter(j=>j.organizationId===order.organizationId&&j.repairOrderId===order.id&&j.estimateVersionId===estimate.id&&j.authorizationId===decision.id&&j.authorizedLineKey===record.lineKey);
  return jobs.length===1?{job:jobs[0],decision}:null;
}
function qualityPassed(evidence: ReturnType<typeof linkedConcernJob>) {
  const job=evidence?.job;
  return job?.status==="QC_PASSED"&&job.qcPassedAt&&job.qcPassedAt>=evidence!.decision.decidedAt&&(!job.qcFailedAt||job.qcPassedAt>job.qcFailedAt);
}
export function currentConcernStatus(order: ScopeEvidence, record: Pick<ConcernRecord, "workState" | "estimateId" | "lineKey">) {
  if (!record.estimateId || !record.lineKey) return record.workState === "DIAGNOSING" ? "Diagnosing" : "Reported";
  const estimate = latestEstimate(order);
  const linked=linkedConcernJob(order,record);
  // A later supplement does not erase exact, previously completed quality evidence.
  if (!estimate || estimate.id !== record.estimateId || !estimateItems(estimate.lineItems).some(l => l.key === record.lineKey)) return qualityPassed(linked)?"Resolved · QC passed (prior estimate)":"Review superseded estimate link";
  if (estimate.status === "DRAFT") return "Estimate draft";
  if (estimate.status !== "PRESENTED") return qualityPassed(linked)?"Resolved · QC passed":"Review estimate status";
  const decision = decisionFor(order, estimate);
  if (!decision) return estimate.authorizations.length ? "Decision evidence unclear" : "Awaiting decision";
  if (decision.disposition === "DECLINED") return "Declined";
  if (decision.disposition === "DEFERRED") return "Deferred";
  if (!["ACCEPTED", "PARTIAL"].includes(decision.disposition)) return "Review authorization";
  if (!decision.keys.includes(record.lineKey)) return "Not approved in partial decision";
  if (!linked) {
    const any = order.repairJobs.some(j=>j.organizationId===order.organizationId&&j.repairOrderId===order.id&&j.estimateVersionId===estimate.id&&j.authorizationId===decision.id&&j.authorizedLineKey===record.lineKey);
    return any?"Review linked jobs":"Approved · job not recorded";
  }
  const {job}=linked;
  if (qualityPassed(linked)) return "Resolved · QC passed";
  if (job.status === "QC_PASSED") return "Review quality evidence";
  if (job.status === "READY_FOR_QC") return "Ready for QC";
  if (["IN_PROGRESS", "PAUSED", "DISPATCHED"].includes(job.status)) return "Repair in progress";
  if (job.status === "WAITING_PARTS") return "Waiting for parts";
  if (job.status === "CANCELLED") return "Review cancelled job";
  return "Approved · " + job.status.toLowerCase().replaceAll("_", " ");
}
/** Transfer only an explicitly declined/deferred repair recommendation, never financial or approval data. */
export function deferredItems(order: ScopeEvidence) {
  const estimate = latestEstimate(order);
  if (!estimate || estimate.status !== "PRESENTED") return [];
  const decision = decisionFor(order, estimate);
  if (!decision || !["DECLINED","DEFERRED","PARTIAL"].includes(decision.disposition)) return [];
  return estimateItems(estimate.lineItems).filter(item => item.type === "LABOR" && !decision.keys.includes(item.key) &&
    !order.repairJobs.some(job => job.organizationId === order.organizationId && job.repairOrderId === order.id && job.authorizedLineKey === item.key))
    .map(item => ({ ...item, estimateId: estimate.id, authorizationId: decision.id, disposition: decision.disposition === "PARTIAL" ? "Not approved" : decision.disposition === "DECLINED" ? "Declined" : "Deferred" }));
}
export function parseConcernSnapshot(value: unknown, identity: Omit<ConcernSnapshot, "records">): ConcernRecord[] {
  const s = object(value);
  if (!s || s.orderId !== identity.orderId || s.visitId !== identity.visitId || s.vehicleId !== identity.vehicleId || s.customerId !== identity.customerId || !Array.isArray(s.records) || s.records.length > CONCERN_LIMIT) throw new Error("Concern register evidence is unavailable.");
  const ids = new Set<string>();
  for (const value of s.records) {
    const r = object(value);
    if (!r || typeof r.id !== "string" || !r.id || ids.has(r.id) || typeof r.description !== "string" || !r.description.trim() || !["INTAKE","ADDITIONAL_INTAKE","REPORTED","PRIOR_RECOMMENDATION"].includes(String(r.source)) ||
      typeof r.reportedAt !== "string" || !Number.isFinite(+new Date(r.reportedAt)) || typeof r.reportedBy !== "string" || typeof r.ownerId !== "string" || typeof r.ownerName !== "string" ||
      !(r.reviewDate === null || typeof r.reviewDate === "string") || typeof r.note !== "string" || !["REPORTED","DIAGNOSING"].includes(String(r.workState)) ||
      [r.diagnosisId,r.estimateId,r.lineKey].some(x=>x!==null&&typeof x!=="string") || Boolean(r.estimateId)!==Boolean(r.lineKey)) throw new Error("Concern register evidence is unavailable.");
    if (r.source === "PRIOR_RECOMMENDATION") {
      const p = object(r.prior);
      if (!p || ["orderId","orderNumber","estimateId","authorizationId","lineKey"].some(k => typeof p[k] !== "string" || !p[k])) throw new Error("Deferred recommendation provenance is unavailable.");
    } else if (r.prior !== null) throw new Error("Concern source evidence is unavailable.");
    ids.add(r.id);
  }
  return s.records as ConcernRecord[];
}
export function validReviewDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(+new Date(value+"T00:00:00Z")) && new Date(value+"T00:00:00Z").toISOString().slice(0,10) === value;
}
