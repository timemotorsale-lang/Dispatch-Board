import { TaskStatus, type Prisma } from "@prisma/client";
import type { EnterpriseCommandCommitInput } from "@/server/enterprise-command/repository";
import { closeOutstandingRepairWork } from "@/server/repair-order/close-outstanding-work";
import { setRepairOrderTaskStatus } from "@/server/repair-order/task-bridge";
import { commercialLines, type CommercialLine } from "@/lib/service-commercial-ledger";

type ScopeLine = CommercialLine & { workTypeCode?: string; plannedCorrection?: string };

/** Price and billed hours can change without invalidating the physical work already documented. */
export function sameAuthorizedJobScope(oldLines: ScopeLine[], oldKeys: string[], newLines: ScopeLine[], newKeys: string[], laborKey: string) {
  const scope = (lines: ScopeLine[], keys: string[]) => {
    const selected = lines.filter(line => keys.includes(line.key));
    const labor = selected.find(line => line.type === "LABOR" && line.key === laborKey);
    if (!labor) return null;
    const oneLabor = selected.filter(line => line.type === "LABOR").length === 1;
    const parts = selected.filter(line => line.type === "PART" && (line.laborLineKey === laborKey || (!line.laborLineKey && oneLabor)))
      .map(line => JSON.stringify([line.description, line.partNumber ?? "", line.quantity])).sort();
    return JSON.stringify([labor.description, labor.workTypeCode ?? "", labor.plannedCorrection ?? "", labor.quantity, parts]);
  };
  const original = scope(oldLines, oldKeys);
  return original !== null && original === scope(newLines, newKeys);
}

/** Reconcile only after an attributable decision on the revised estimate. Never delete execution evidence. */
export async function reconcileApprovedEstimateJobs(tx: Prisma.TransactionClient, command: EnterpriseCommandCommitInput, estimate: { id: string; lineItems: unknown; supersedesId: string | null }, authorization: { id: string; authorizedLineKeys: unknown }) {
  if (!estimate.supersedesId) return { retained: [], superseded: [] };
  if (await tx.serviceInvoice.findFirst({ where: { organizationId: command.organizationId, repairOrderId: command.subjectId, status: "POSTED" }, select: { id: true } })) throw new Error("An issued invoice cannot be reauthorized through an estimate revision. Use billing adjustments.");
  const jobs = await tx.repairJob.findMany({ where: { organizationId: command.organizationId, repairOrderId: command.subjectId, status: { not: "CANCELLED" } }, include: { estimateVersion: { select: { lineItems: true } }, authorization: { select: { authorizedLineKeys: true } } } });
  const lines = commercialLines(estimate.lineItems);
  const keys = authorization.authorizedLineKeys as string[];
  const superseded = new Set(jobs.filter(job => !sameAuthorizedJobScope(commercialLines(job.estimateVersion.lineItems), job.authorization.authorizedLineKeys as string[], lines, keys, job.authorizedLineKey)).map(job => job.id));
  // A dependent job cannot silently inherit a prerequisite that has just been cancelled.
  let changed = true;
  while (changed) {
    changed = false;
    for (const job of jobs) if (!superseded.has(job.id) && Array.isArray(job.dependencyJobIds) && job.dependencyJobIds.some(id => typeof id === "string" && superseded.has(id))) { superseded.add(job.id); changed = true; }
  }
  const retired = jobs.filter(job => superseded.has(job.id));
  if (retired.length && command.payload.confirmJobReplacement !== true) throw new Error("Revised scope replaces existing repair jobs. Open staff approval, review prior work and confirm job replacement before approving.");
  if (retainedDuplicate(jobs.filter(job => !superseded.has(job.id)).map(job => job.authorizedLineKey))) throw new Error("Multiple existing jobs match the same revised line. Review the duplicate jobs before approving the revision.");
  if (retired.length) {
    await closeOutstandingRepairWork(tx, { organizationId: command.organizationId, repairOrderId: command.subjectId, actorUserId: command.actorUserId, reason: command.reason, correlationId: command.correlationId, occurredAt: new Date(), supersededJobIds: retired.map(job => job.id) });
    for (const job of retired) await setRepairOrderTaskStatus(tx, { organizationId: command.organizationId, repairOrderId: command.subjectId, actorUserId: command.actorUserId, assignmentKey: `REPAIR_JOB:${job.id}`, status: TaskStatus.COMPLETED });
  }
  const retained = jobs.filter(job => !superseded.has(job.id));
  for (const job of retained) {
    const line = lines.find(line => line.key === job.authorizedLineKey)!;
    await tx.repairJob.update({ where: { id: job.id }, data: { estimateVersionId: estimate.id, authorizationId: authorization.id, authorizedAmountCents: line.quantity * line.unitPriceCents, version: { increment: 1 } } });
  }
  const history = (job: typeof jobs[number]) => ({ id: job.id, jobNumber: job.jobNumber, priorStatus: job.status, previousEstimateId: job.estimateVersionId, previousAuthorizationId: job.authorizationId });
  return { retained: retained.map(job => ({ ...history(job), estimateId: estimate.id, authorizationId: authorization.id })), superseded: retired.map(history) };
}

const retainedDuplicate = (keys: string[]) => new Set(keys).size !== keys.length;
