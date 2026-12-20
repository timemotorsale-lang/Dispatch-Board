/** Internal evidence only. An operator statement is not independent transaction evidence
 * and cannot change DealerCenter, the shadow ledger, an import outcome, or cutover readiness.
 */
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { readPostingEvidence, postingEvidenceKey, type PostingEvidence, type PostingEvidenceKind } from "../domain/posting-evidence";
import { collectionsAccess, recordAccountEvent } from "./access";
import { visibilityWhere } from "./account-service";

type Db = Prisma.TransactionClient;
export const POSTING_EVIDENCE_EVENT = "DMS_POSTING_EVIDENCE";

export type SavedPostingEvidence = PostingEvidence & { verifiedAt: string; verifiedBy: string | null };
export async function loadPostingEvidence(db: Db, organizationId: string, accountIds?: string[]) {
  const events = await db.collectionAccountEvent.findMany({
    where: { organizationId, type: POSTING_EVIDENCE_EVENT, ...(accountIds ? { accountId: { in: accountIds } } : {}) },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    select: { accountId: true, reason: true, after: true, occurredAt: true, userId: true }
  });
  const out: Record<string, SavedPostingEvidence> = {};
  for (const event of events) {
    if (!event.accountId) continue;
    const key = event.accountId + ":" + event.reason;
    const evidence = readPostingEvidence(event.after);
    if (evidence && !out[key]) out[key] = { ...evidence, verifiedAt: event.occurredAt.toISOString(), verifiedBy: event.userId };
  }
  return out;
}

/** Caller holds the organization's automation lock and account lock. Retries never change a saved statement. */
export async function savePostingEvidence(db: Db, args: { organizationId: string; accountId: string; actorId: string; kind: PostingEvidenceKind; recordId: string; evidence: PostingEvidence }) {
  const { organizationId, accountId, actorId, kind, recordId, evidence } = args;
  const reason = postingEvidenceKey(kind, recordId);
  const prior = await db.collectionAccountEvent.findFirst({ where: { organizationId, accountId, type: POSTING_EVIDENCE_EVENT, reason }, select: { after: true } });
  if (prior) {
    const saved = readPostingEvidence(prior.after);
    if (saved && saved.postedDate === evidence.postedDate && saved.reference === evidence.reference && saved.note === evidence.note) return false;
    throw new CollectionsError("Verification is already saved for this entry. Review that record; do not create another posting.", 409);
  }
  await recordAccountEvent(db, { organizationId, accountId, userId: actorId, type: POSTING_EVIDENCE_EVENT, reason, after: evidence });
  return true;
}

type Account = { id: string; buyerNameRaw: string; dealNumber: string | null };
const accountSelect = { id: true, buyerNameRaw: true, dealNumber: true } as const;
export type PostingQueueRow = {
  accountId: string; name: string; dealNumber: string | null; kind: PostingEvidenceKind; recordId: string; amountCents: number | null;
  description: string; status: string; createdAt: string; evidence: SavedPostingEvidence | null;
};
export async function getPostingQueue(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "VIEW_DASHBOARD");
  const organizationId = access.organizationId;
  const account = { organizationId, ...(await visibilityWhere(access)) };
  // Include closed accounts: recovery verification can outlive active collection work.
  const scope = { organizationId, account };
  const [extensions, adjustments, recoveries, chargeoffs, payments, reported, evidence] = await Promise.all([
    prisma.extensionRequest.findMany({ where: { ...scope, status: { in: ["APPROVED", "APPLIED"] } }, include: { account: { select: accountSelect } } }),
    prisma.accountAdjustment.findMany({ where: { ...scope, status: { in: ["APPROVED", "POSTED_IN_DMS", "CONFIRMED_BY_IMPORT", "NOT_FOUND_IN_IMPORT"] } }, include: { account: { select: accountSelect } } }),
    prisma.collectionRecoveryOutcome.findMany({ where: scope, include: { account: { select: accountSelect } } }),
    prisma.collectionChargeOff.findMany({ where: { ...scope, status: "APPROVED" }, include: { account: { select: accountSelect } } }),
    prisma.collectionRecoveryPayment.findMany({ where: { organizationId, chargeOff: { organizationId, account } }, include: { chargeOff: { select: { account: { select: accountSelect } } } } }),
    prisma.customerReportedPayment.findMany({ where: { ...scope, status: "NOT_FOUND" }, include: { account: { select: accountSelect } } }),
    // Read evidence only for accounts visible under this role, including historical accounts.
    prisma.collectionAccountEvent.findMany({ where: { organizationId, type: POSTING_EVIDENCE_EVENT, account }, select: { accountId: true, reason: true, after: true, occurredAt: true, userId: true }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }] })
  ]);
  const byKey = new Map<string, SavedPostingEvidence>();
  for (const e of evidence) {
    const k = e.accountId + ":" + e.reason, value = readPostingEvidence(e.after);
    if (value && !byKey.has(k)) byKey.set(k, { ...value, verifiedAt: e.occurredAt.toISOString(), verifiedBy: e.userId });
  }
  const row = (a: Account, kind: PostingEvidenceKind, id: string, description: string, status: string, created: Date, amountCents: number | null): PostingQueueRow => ({
    accountId: a.id, name: a.buyerNameRaw, dealNumber: a.dealNumber, kind, recordId: id, description, status, createdAt: created.toISOString(), amountCents,
    evidence: byKey.get(a.id + ":" + postingEvidenceKey(kind, id)) ?? null
  });
  const rows = [
    ...extensions.map(e => row(e.account, "extension", e.id, e.requestedTerms, e.status, e.createdAt, null)),
    ...adjustments.filter(a => a.status !== "NOT_FOUND_IN_IMPORT").map(a => row(a.account, "adjustment", a.id, a.type, a.status, a.createdAt, a.amountCents)),
    ...adjustments.filter(a => a.status === "NOT_FOUND_IN_IMPORT").map(a => row(a.account, "adjustment-review", a.id, a.type, a.status, a.createdAt, a.amountCents)),
    ...recoveries.map(o => row(o.account, "recovery", o.id, "Repo sale and costs", "RECORDED", o.createdAt, o.salePriceCents)),
    ...chargeoffs.map(c => row(c.account, "chargeoff", c.id, "Charge-off", c.status, c.createdAt, c.amountCents)),
    ...payments.map(p => row(p.chargeOff.account, "recovery-payment", p.id, "Recovery payment", "RECORDED", p.createdAt, p.amountCents)),
    ...reported.map(p => row(p.account, "payment-review", p.id, "Reported payment", p.status, p.createdAt, p.amountCents))
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { canVerify: access.role === "ADMIN", rows };
}
