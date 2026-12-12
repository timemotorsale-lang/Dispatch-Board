import { technicianCommentJobStatuses } from "@/lib/technician-comment-access";

export const TECHNICIAN_INSTRUCTION_SUBJECT = "REPAIR_JOB_ADVISOR_INSTRUCTION";
export const RECORD_TECHNICIAN_INSTRUCTION = "RECORD_ADVISOR_TECHNICIAN_INSTRUCTION";

export function canAddTechnicianInstruction(status: string) {
  return technicianCommentJobStatuses.some(allowed => allowed === status);
}

export function normalizeTechnicianInstruction(value: Record<string, unknown>) {
  const jobId = typeof value.jobId === "string" ? value.jobId.trim() : "";
  const text = typeof value.instruction === "string" ? value.instruction.trim() : "";
  const idempotencyKey = typeof value.idempotencyKey === "string" ? value.idempotencyKey.trim() : "";
  if (!jobId || jobId.length > 100 || !text || text.length > 1000) {
    throw new Error("Choose a job and enter an instruction of up to 1,000 characters.");
  }
  if (!idempotencyKey || idempotencyKey.length > 150) throw new Error("The instruction needs a valid request key.");
  return { jobId, text, idempotencyKey };
}
