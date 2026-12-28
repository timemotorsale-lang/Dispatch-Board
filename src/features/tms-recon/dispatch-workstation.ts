import { waitingJobPartsReady } from "@/lib/repair-job-parts-readiness";
import { repairReviewHref, type RepairWorkflowStep } from "@/lib/repair-workflow-review";

type Assignment = { status: string; position: string | null } | null;
type Clock = { technicianUserId: string; state: string; accumulatedMinutes: number };

/** Read only the assigned technician's persisted clock, and never infer a clock from job status. */
export function projectAssignedLabor(clocks: Clock[], assignedTechnicianId: string | null, permitted: boolean) {
  if (!permitted || !assignedTechnicianId) return null;
  const found = clocks.filter(clock => clock.technicianUserId === assignedTechnicianId);
  if (found.length !== 1) return null;
  const { state, accumulatedMinutes } = found[0];
  if (!["NOT_STARTED", "RUNNING", "PAUSED", "FINISHED"].includes(state) || !Number.isInteger(accumulatedMinutes) || accumulatedMinutes < 0) return null;
  return { state, recordedMinutes: accumulatedMinutes };
}

/** Personal queue follows recorded dispatch position, not an inferred technician ranking. */
export function personalDispatchOrder<T extends { assignment: Assignment; assignmentIssue: boolean }>(rows: T[]) {
  const rank = (row: T) => row.assignmentIssue ? 3 : row.assignment?.status === "ACTIVE" && row.assignment.position === "CURRENT" ? 0 : row.assignment?.status === "STAGED" && row.assignment.position === "NEXT" ? 1 : 2;
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

type ActionInput = Parameters<typeof waitingJobPartsReady>[0] & {
  queue: string;
  status: string;
  assignment: Assignment;
  assignmentIssue: boolean;
  canDispatch: boolean;
  canViewParts: boolean;
};

/** Links open canonical tools. They do not authorize transitions. */
export function dispatchWorkstationAction(job: ActionInput): { step?: RepairWorkflowStep; label: string } {
  if (job.assignmentIssue) return { label: "Review assignment conflict" };
  if (job.queue === "qc") return { step: "qc", label: "Open RO quality review" };
  if (job.status === "WAITING_PARTS" && !waitingJobPartsReady(job)) {
    return job.canViewParts ? { step: "parts", label: "Review RO parts" } : { label: "Review parts blocker in RO" };
  }
  if (job.assignment?.status === "ACTIVE") return { step: "repair", label: "Open assigned repair" };
  if (job.assignment?.status === "STAGED") return { step: "repair", label: "Review staged job" };
  if (job.queue === "ready" && job.canDispatch) return { step: "assignment", label: "Open RO assignment" };
  return { label: "Review repair order" };
}

export function dispatchPartsLabel(job: (Parameters<typeof waitingJobPartsReady>[0] & { status: string })): string {
  if (job.partsRequired === false && !job.partDemands?.length) return "No linked requirement";
  if (job.status === "WAITING_PARTS" && waitingJobPartsReady(job)) return "Ready for assignment";
  if (!job.partDemands?.length) return "Demand not recorded";
  return job.partDemands.length === 1 ? "1 linked demand · review" : `${job.partDemands.length} linked demands · review`;
}

/** Vendor coordination links retain the selected work and only expose verified capabilities. */
export function vendorHandoffLinks(repairOrderId: string, returnTo: string, permissions: { canViewEvidence: boolean; canOpenPartsOverview: boolean }) {
  const context = { returnTo, returnLabel: "Back to vendor work" };
  return [
    { label: "RO Overview", href: repairReviewHref(repairOrderId, undefined, { ...context, tool: "roOverview" }) },
    ...(permissions.canViewEvidence ? [{ label: "Documents & photos", href: repairReviewHref(repairOrderId, undefined, { ...context, tool: "attachments" }) }] : []),
    ...(permissions.canOpenPartsOverview ? [{ label: "Parts Overview", href: repairReviewHref(repairOrderId, undefined, { ...context, tool: "partsOverview" }) }] : []),
  ];
}
