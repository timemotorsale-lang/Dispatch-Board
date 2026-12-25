import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { resolveSystemOfRecord } from "../config/flags";
import { chicagoToday } from "../domain/money-dates";
import { READINESS_TOPICS, isIdenticalReadinessReview, parseReadinessReview, readinessReviewState, type ReadinessReview } from "../domain/cutover-readiness";
import { collectionsAccess } from "./access";
import { loadCollectionsSettings } from "./settings-store";
import { getReconciliation } from "./reconciliation-service";

const EVENT = "CUTOVER_POLICY_EVIDENCE";
// Advance this revision when calculation or readiness rules change. Settings are bound separately.
const POLICY_REVISION = "parallel-servicing-2026-12-20-v3";

async function currentPolicy(db: Prisma.TransactionClient, org: string) {
  const settings = await loadCollectionsSettings(org, db);
  // Conservative: even a non-financial settings change can require an operations or compliance review.
  const mappingEvents = await db.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: null, type: { in: ["SHADOW_GL_MAPPING_APPROVED", "STANDALONE_GL_MAPPING_APPROVED"] } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, reason: true, type: true } });
  const currentMappings = new Map<string, string>();
  for (const event of mappingEvents) { const key = `${event.type}:${event.reason}`; if (!currentMappings.has(key)) currentMappings.set(key, event.id); }
  const relevant = { revision: POLICY_REVISION, settings, mappings: [...currentMappings.entries()].sort(([a], [b]) => a.localeCompare(b)) };
  return { fingerprint: createHash("sha256").update(JSON.stringify(relevant)).digest("hex"), allocationOrder: settings.ledger.allocationOrder, weekendRule: settings.ledger.weekendRule, holidays: settings.ledger.holidays, revision: POLICY_REVISION };
}

function savedReview(value: Prisma.JsonValue | null): ReadinessReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  try { return parseReadinessReview({ ...value, confirmed: true }, "9999-12-31"); } catch { return null; }
}

async function evidenceFor(db: Prisma.TransactionClient, org: string) {
  const rows = await db.collectionAccountEvent.findMany({ where: { organizationId: org, type: EVENT, accountId: null }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, after: true, userId: true, occurredAt: true } });
  return rows.flatMap(r => { const review = savedReview(r.after); return review ? [{ id: r.id, review, recordedBy: r.userId, recordedAt: r.occurredAt.toISOString() }] : []; });
}

export async function getCutoverReadiness(actor: AuthenticatedUser | null, transaction?: Prisma.TransactionClient) {
  const db = transaction ?? prisma;
  const access = await collectionsAccess(actor, "APPROVE_MONEY", db);
  const [policy, evidence, reconciliation, standalonePending] = await Promise.all([currentPolicy(db, access.organizationId), evidenceFor(db, access.organizationId), getReconciliation(actor, "DIFFERENT", 1, transaction), db.collectionContractOpening.count({ where: { organizationId: access.organizationId, status: "OPEN" } })]);
  const topics = READINESS_TOPICS.map(topic => {
    const history = evidence.filter(r => r.review.topic === topic.key);
    return { ...topic, history, status: readinessReviewState(history[0]?.review ?? null, policy.fingerprint) };
  });
  return { today: chicagoToday(), systemOfRecord: resolveSystemOfRecord(), policy, topics, standalonePending, reconciliation: { gate: reconciliation.gate, asOfDate: reconciliation.asOfDate, fresh: reconciliation.fresh, counts: reconciliation.counts, evidenceFingerprint: reconciliation.evidenceFingerprint }, locked: true as const };
}

export async function saveCutoverEvidence(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  let review: ReadinessReview;
  try { review = parseReadinessReview(input, chicagoToday()); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid review evidence."); }
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const policy = await currentPolicy(tx, access.organizationId);
    if (policy.fingerprint !== review.policyFingerprint) throw new CollectionsError("Servicing policy changed. Refresh and review the current rules before recording evidence.", 409);
    const latest = (await evidenceFor(tx, access.organizationId)).find(r => r.review.topic === review.topic);
    if (latest && latest.recordedBy === access.actor.id && isIdenticalReadinessReview(latest.review, review)) return { ok: true, message: "This evidence was already recorded.", id: latest.id };
    if ((latest?.id ?? null) !== review.previousId) throw new CollectionsError("Another review was recorded. Reload before updating the evidence.", 409);
    if (review.action === "WITHDRAW" && (!latest || latest.review.action === "WITHDRAW")) throw new CollectionsError("There is no recorded evidence to withdraw.", 409);
    const occurredAt = new Date(Math.max(Date.now(), latest ? new Date(latest.recordedAt).getTime() + 1 : 0));
    const event = await tx.collectionAccountEvent.create({ data: { organizationId: access.organizationId, type: EVENT, userId: access.actor.id, reason: review.topic, before: latest ? JSON.parse(JSON.stringify(latest.review)) as Prisma.InputJsonValue : undefined, after: JSON.parse(JSON.stringify(review)) as Prisma.InputJsonValue, occurredAt } });
    return { ok: true, message: "Evidence recorded. Financial authority and cutover lock are unchanged.", id: event.id };
  });
}
