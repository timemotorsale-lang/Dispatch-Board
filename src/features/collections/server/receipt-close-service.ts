import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { chicagoToday } from "../domain/money-dates";
import { isPaymentTender, postingAmounts, readPaymentPosting } from "../domain/payment-posting";
import { parseReceiptObservations, receiptCloseOutcome, summarizeReceiptDay, type ReceiptObservation } from "../domain/receipt-close";
import { collectionsAccess } from "./access";
import { parseCloseDate } from "./daily-close-service";
import { loadReceiptRegisterRows } from "./payment-register";

const EVENT = "RECEIPT_DAILY_RECONCILIATION";
type Db = Prisma.TransactionClient;
type Payload = { version: 1; date: string; fingerprint: string; observations: ReceiptObservation[]; status: ReturnType<typeof receiptCloseOutcome>["status"]; evidence: string; note: string; acknowledgePending: boolean; pendingCount: number; pendingCents: number; comparison?: ReturnType<typeof receiptCloseOutcome>["differences"]; counts?: { received: number; reported: number; void: number; review: number; reversed: number } };
function readPayload(value: Prisma.JsonValue): Payload {
  const p = value as unknown as Payload | null;
  if (!p || p.version !== 1 || typeof p.date !== "string" || typeof p.fingerprint !== "string" || !Array.isArray(p.observations) || typeof p.evidence !== "string" || typeof p.note !== "string" || typeof p.acknowledgePending !== "boolean" || !["RECONCILED", "DIFFERENCES", "EVIDENCE_REVIEW", "PENDING_ACKNOWLEDGMENT"].includes(p.status)) throw new CollectionsError("A saved receipt review has an unsupported format.", 409);
  return p;
}
export async function loadReceiptCloseDay(db: Db, org: string, date: string) {
  const rows = await loadReceiptRegisterRows(db, org, date, date);
  const entries = rows.map(row => {
    const posting = row.applicationStatus === "APPLIED" && row.evidence.posting.length === 1 ? readPaymentPosting(row.evidence.posting[0]) : null;
    return { id: row.id, amountCents: row.amountCents, tender: isPaymentTender(row.tender) ? row.tender : null, receiptStatus: row.receiptStatus, applicationStatus: row.applicationStatus, unappliedCents: posting ? postingAmounts(posting).unappliedCents : 0 };
  });
  // Include exact source evidence; receipt edits, backdated intake, application or reversal stale the review.
  const fingerprint = createHash("sha256").update(JSON.stringify({ version: 1, date, rows: rows.map(r => ({ id: r.id, accountId: r.accountId, amountCents: r.amountCents, tender: r.tender, status: r.reportStatus, receipt: r.receiptStatus, application: r.applicationStatus, reference: r.reference, evidence: r.evidence })).sort((a,b) => a.id.localeCompare(b.id)) })).digest("hex");
  const events = await db.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: null, reason: date, type: EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 50, select: { id: true, userId: true, occurredAt: true, after: true } });
  const history = events.map(e => ({ ...readPayload(e.after), id: e.id, userId: e.userId, recordedAt: e.occurredAt.toISOString() }));
  const latest = history[0] ?? null;
  return { date, fingerprint, ...summarizeReceiptDay(entries), history, latest, stale: Boolean(latest && latest.fingerprint !== fingerprint) };
}
export async function getReceiptClose(actor: AuthenticatedUser | null, requestedDate?: string) {
  const date = parseCloseDate(requestedDate ?? chicagoToday());
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db);
    const data = await loadReceiptCloseDay(db, access.organizationId, date);
    const users = await db.user.findMany({ where: { id: { in: data.history.flatMap(h => h.userId ? [h.userId] : []) }, appointmentLocationAccess: { some: { location: { organizationId: access.organizationId } } } }, select: { id: true, name: true } });
    const names = new Map(users.map(u => [u.id, u.name]));
    return { ...data, history: data.history.map(h => ({ ...h, recordedBy: names.get(h.userId ?? "") ?? "Former staff" })) };
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}
export async function saveReceiptClose(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const date = parseCloseDate(input.date);
  const evidence = typeof input.evidence === "string" ? input.evidence.trim() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (input.confirmEvidence !== true || evidence.length < 5 || evidence.length > 1000 || note.length > 1000) throw new CollectionsError("Confirm the independent evidence and identify the count sheets or provider reports (5–1,000 characters).");
  if (typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint) || !(input.expectedReviewId === null || typeof input.expectedReviewId === "string")) throw new CollectionsError("Reload the receipt worksheet before saving.", 409);
  let observations: ReceiptObservation[];
  try { observations = parseReceiptObservations(input.observations, input.confirmBlankZero === true); } catch (e) { throw new CollectionsError(e instanceof Error ? e.message : "Invalid observations."); }
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db);
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-close:${access.organizationId}:${date}`}))`;
    const data = await loadReceiptCloseDay(db, access.organizationId, date);
    if (data.fingerprint !== input.fingerprint) throw new CollectionsError("Payment evidence changed. Reload and review the day again.", 409);
    const acknowledgePending = input.acknowledgePending === true;
    const { status, differences } = receiptCloseOutcome(data, observations, acknowledgePending);
    if (status !== "RECONCILED" && note.length < 5) throw new CollectionsError("Record the exception and follow-up before saving this open review.");
    if (data.pendingCount && acknowledgePending && note.length < 5) throw new CollectionsError("Record the follow-up for the pending applications.");
    const payload: Payload = { version: 1, date, fingerprint: data.fingerprint, observations, status, evidence, note, acknowledgePending, pendingCount: data.pendingCount, pendingCents: data.pendingCents, comparison: differences, counts: { received: data.receivedCount, reported: data.reportedCount, void: data.voidCount, review: data.reviewCount, reversed: data.reversedCount } };
    const latest = data.latest;
    if (latest && latest.userId === access.actor.id && Object.entries(payload).every(([key, value]) => isDeepStrictEqual(latest[key as keyof Payload], value))) return { ok: true, duplicate: true, status, message: status === "RECONCILED" ? "Receipt day already reconciled." : "Open review already saved." };
    if ((latest?.id ?? null) !== input.expectedReviewId) throw new CollectionsError("Another manager saved a review. Reload before saving.", 409);
    await db.collectionAccountEvent.create({ data: { organizationId: access.organizationId, accountId: null, userId: access.actor.id, type: EVENT, reason: date, occurredAt: new Date(Math.max(Date.now(), latest ? Date.parse(latest.recordedAt) + 1 : 0)), before: { previousId: latest?.id ?? null }, after: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue } });
    return { ok: true, duplicate: false, status, message: status === "RECONCILED" ? "Receipt day reconciled." : "Open review saved. Receipt close is blocked until the exception is resolved." };
  }, { timeout: 30_000 });
}
