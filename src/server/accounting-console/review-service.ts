import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { allocationReview, matchReview, type ReviewResult } from "@/lib/accounting-console/review-assistant";
import { emptyAccountingState, type AccountingState } from "@/lib/accounting-console/types";
import { prisma } from "@/server/db/client";
import { AccountingError, type AccountingAccess } from "./policy";
import { rankReviewCandidates } from "./review-provider";

const domain = "ACCOUNTING_REVIEW_ASSISTANT";
const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
function identifier(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 160 || /[\x00-\x1f]/.test(value)) throw new AccountingError("Select a current record.");
  return value;
}
const pilot = (organizationId: string) => prisma.accountingConsolePilot.findUnique({ where: { organizationId }, select: { state: true, revision: true } });
export async function reviewAccounting(access: AccountingAccess, input: Record<string, unknown>): Promise<ReviewResult> {
  const task = input.task;
  if (task !== "match" && task !== "allocation") throw new AccountingError("Choose a review action.");
  const rowId = identifier(input.rowId);
  const current = await pilot(access.organizationId);
  const revision = current?.revision ?? 0;
  if (input.revision !== revision) throw new AccountingError("Accounting records changed. Refresh before requesting suggestions.", 409);
  const state = current ? current.state as unknown as AccountingState : emptyAccountingState();
  const base = task === "match" ? { candidates: matchReview(state, rowId, identifier(input.bankId), identifier(input.waveId)), notice: undefined }
    : allocationReview(state, rowId);
  if (!base.candidates.length) return { ...base, mode: "rules", revision, reviewId: null };
  const id = "review-" + digest(["evidence-v1", access.organizationId, access.user.id, task, rowId, input.bankId ?? null, input.waveId ?? null, revision, process.env.ACCOUNTING_AI_ENABLED === "true", process.env.ACCOUNTING_AI_MODEL ?? ""]);
  const was = await prisma.enterpriseAuditEvent.findUnique({ where: { id }, select: { metadata: true } });
  function saved(value: unknown): ReviewResult | null {
    const row = value as { order?: string[]; mode?: ReviewResult["mode"] } | null;
    if (!Array.isArray(row?.order) || !row.mode || row.order.length !== base.candidates.length) return null;
    const ordered = row.order.map(candidate => base.candidates.find(item => item.id === candidate));
    if (ordered.some(item => !item) || new Set(row.order).size !== row.order.length) return null;
    return { candidates: ordered.filter(item => item !== undefined), mode: row.mode, revision, reviewId: id, notice: base.notice };
  }
  if (was) {
    const cached = saved(was.metadata);
    if (cached) return cached;
  }
  const ranked = await rankReviewCandidates(task, base.candidates);
  const latest = await prisma.accountingConsolePilot.findUnique({ where: { organizationId: access.organizationId }, select: { revision: true } });
  if ((latest?.revision ?? 0) !== revision) throw new AccountingError("Accounting records changed during review. Refresh and try again.", 409);
  const data = { order: ranked.candidates.map(candidate => candidate.id), mode: ranked.mode, model: ranked.model ?? null, revision, task,
    candidates: ranked.candidates.map(({ id, reasons, match, allocation }) => ({ id, reasons, match, allocation })) };
  const event = await prisma.enterpriseAuditEvent.upsert({
    where: { id }, update: {},
    create: {
      id, domain, organizationId: access.organizationId, actorUserId: access.user.id,
      subjectType: "ACCOUNTING_SOURCE_ROW", subjectId: rowId, eventType: "SUGGESTIONS_SHOWN",
      reason: "Requested review assistance. No accounting record changed.", metadata: data as Prisma.InputJsonValue, correlationId: id,
    }, select: { metadata: true },
  });
  return saved(event.metadata) ?? { candidates: ranked.candidates, mode: ranked.mode, revision, reviewId: id, notice: base.notice };
}

export async function recordReviewDecision(access: AccountingAccess, input: Record<string, unknown>) {
  const id = identifier(input.reviewId);
  const choice = input.decision;
  if (choice !== "stage" && choice !== "dismiss") throw new AccountingError("Choose a review decision.");
  const shown = await prisma.enterpriseAuditEvent.findFirst({ where: {
    id, domain, organizationId: access.organizationId, actorUserId: access.user.id, eventType: "SUGGESTIONS_SHOWN",
  }, select: { metadata: true, subjectId: true } });
  if (!shown) throw new AccountingError("This suggestion is no longer available.", 404);
  const metadata = shown.metadata as { revision?: number; order?: string[] };
  const candidateId = choice === "stage" ? identifier(input.candidateId) : null;
  if (candidateId !== null && !metadata.order?.includes(candidateId)) throw new AccountingError("Choose a candidate from this review.");
  const current = await prisma.accountingConsolePilot.findUnique({ where: { organizationId: access.organizationId }, select: { revision: true } });
  if (metadata.revision !== (current?.revision ?? 0)) throw new AccountingError("Accounting records changed. Refresh and review the current entries.", 409);
  const decisionId = "decision-" + digest([id, choice, candidateId]);
  await prisma.enterpriseAuditEvent.upsert({
    where: { id: decisionId }, update: {},
    create: {
      id: decisionId, organizationId: access.organizationId, actorUserId: access.user.id, domain,
      subjectType: "ACCOUNTING_SOURCE_ROW", subjectId: shown.subjectId, eventType: choice === "stage" ? "CANDIDATE_STAGED" : "SUGGESTIONS_DISMISSED",
      reason: "Recorded a staff review choice. No accounting record changed.", metadata: { candidateId, revision: metadata.revision }, correlationId: id,
    },
  });
  return { recorded: true };
}
