export type QueuePosition = "CURRENT" | "NEXT";
type DispatchSlot = { id: string; technicianUserId: string; position: string; status: string; scheduledEndAt: string | Date };
type QueueJob = { id: string; jobNumber: string; description: string; dispatches: DispatchSlot[] };
export type QueueAssignment = DispatchSlot & { job: Pick<QueueJob, "id" | "jobNumber" | "description"> };

export function dispatchQueue(jobs: QueueJob[]): QueueAssignment[] {
  return jobs.flatMap(({ id, jobNumber, description, dispatches }) =>
    dispatches.filter(item => item.status === "ACTIVE" && item.position === "CURRENT" ||
      item.status === "STAGED" && item.position === "NEXT")
      .map(item => ({ id: item.id, technicianUserId: item.technicianUserId, position: item.position, status: item.status,
        scheduledEndAt: item.scheduledEndAt, job: { id, jobNumber, description } })));
}

export function technicianQueue(queue: QueueAssignment[], technicianId: string, jobId?: string, preference?: QueuePosition) {
  const assignments = queue.filter(item => item.technicianUserId === technicianId);
  const current = assignments.find(item => item.position === "CURRENT" && item.job.id !== jobId);
  const next = assignments.find(item => item.position === "NEXT" && item.job.id !== jobId);
  const existing = assignments.find(item => item.job.id === jobId);
  const available: QueuePosition[] = [];
  if (!current) available.push("CURRENT");
  if (!next) available.push("NEXT");
  const position = preference && available.includes(preference) ? preference :
    existing && available.includes(existing.position as QueuePosition) ? existing.position as QueuePosition : available[0];
  return { current, next, existing, available, position };
}
