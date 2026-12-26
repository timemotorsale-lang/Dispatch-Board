/** Current blocker age is a read-only evidence claim, not a reconstructed stage clock. */
import type { LifecycleClockEvent } from "./operations-intelligence";

export type BlockerAge = { minutes: number; source: string };
const valid = (d: Date | null | undefined, openedAt: Date, now: Date): d is Date => d instanceof Date && Number.isFinite(+d) && d >= openedAt && d <= now;
const age = (at: Date, now: Date, source: string): BlockerAge => ({minutes: Math.floor((+now - +at) / 60000), source});
const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
type Life = {version?: number; stage: string; operatingState: string; blockerCodes: unknown; events: Array<Partial<LifecycleClockEvent>>};

/** The known event must anchor the current revision, with an unbroken suffix of
 * events that deliberately do not change blocker state. Older missing history
 * need not prevent timing an explicitly recorded new blocker episode. */
export function canonicalCurrentBlockerStart(life: Life | null, openedAt: Date, now: Date): { code: string; at: Date } | null {
  if (!life || !Number.isSafeInteger(life.version) || !Array.isArray(life.blockerCodes) || !life.events.length || life.events.length > 500) return null;
  const events = [...life.events].sort((a,b)=>(b.sequence??-1)-(a.sequence??-1));
  let expected = life.version!, latest = now;
  for (const e of events) {
    if (e.sequence !== expected-- || !valid(e.occurredAt, openedAt, latest) || e.toStage !== life.stage || e.toOperatingState !== life.operatingState) return null;
    const at=e.occurredAt;
    const payload=record(e.payload);
    const code = e.eventType === "STAGE_MOVED" && life.stage === "PARTS_RESOURCE_READINESS" && life.operatingState === "WAITING" && ["DISPATCH_WORK_STAGING","REPAIR_EXECUTION"].includes(e.fromStage??"") && payload.returnReason === "PARTS_NOT_READY" ? "BLK-WAITING_PARTS"
      : e.eventType === "SCOPE_CHANGE_SUBMITTED" && life.stage === "FINDINGS_REPAIR_PLAN" && life.operatingState === "BLOCKED" && typeof payload.scopeChangeId === "string" && payload.scopeChangeId ? "BLK-SCOPE-CHANGED"
      : e.eventType === "QC_FAILED_REWORK" && life.stage === "REPAIR_EXECUTION" && life.operatingState === "REWORK" && typeof payload.inspectionId === "string" && payload.inspectionId ? "BLK-QC-FAILED" : null;
    if (code) return life.blockerCodes.includes(code) ? {code, at} : null;
    // Draft, override and non-safety evidence publication leave current blocker
    // codes untouched in the canonical repository. Other events are not proof.
    if (e.fromStage!==e.toStage || e.fromOperatingState!==e.toOperatingState || !(e.eventType==="DRAFT_SAVED" || e.eventType==="OVERRIDE_GRANTED" || e.eventType==="STAGE_EVIDENCE_PUBLISHED" && life.stage!=="SAFETY_MOBILITY_TRIAGE")) return null;
    latest=at;
  }
  return null;
}

export function currentReconBlockerAges(input: {
  openedAt: Date; now: Date; codes: string[]; lifecycle: Life | null;
  estimate?: {status: string; presentedAt?: Date; authorizations: Array<{disposition: string}>};
  jobs: Array<{qcFailedAt: Date|null; qcPassedAt: Date|null}>;
}): Record<string, BlockerAge> {
  const {openedAt, now, codes, lifecycle, estimate, jobs}=input;
  const result: Record<string, BlockerAge>={};
  if (!valid(openedAt, openedAt, now)) return result;
  const hold=canonicalCurrentBlockerStart(lifecycle,openedAt,now);
  if (hold && codes.includes(hold.code)) result[hold.code]=age(hold.at,now,"Current canonical hold");
  // Only a current presented revision without a prior decision demonstrates a
  // pending response from presentation. Deferred/revoked cycles need new evidence.
  if (codes.includes("WAITING_APPROVAL") && estimate?.status==="PRESENTED" && !estimate.authorizations.length && valid(estimate.presentedAt,openedAt,now)) result.WAITING_APPROVAL=age(estimate.presentedAt,now,"Since current estimate presented");
  const failed=jobs.filter(j=>j.qcFailedAt && (!j.qcPassedAt || j.qcPassedAt<j.qcFailedAt));
  if (codes.includes("QC_FAILED") && failed.length && failed.every(j=>valid(j.qcFailedAt,openedAt,now))) {
    const oldest=failed.map(j=>j.qcFailedAt!).sort((a,b)=>+a-+b)[0];
    result.QC_FAILED=age(oldest,now,"Oldest recorded unresolved QC failure");
  }
  return result;
}
