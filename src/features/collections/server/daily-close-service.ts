import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { CollectionsError } from "../config/permissions";
import { CLOSE_SOURCES, closeAccountingInventory, closeReviewStatus, closeSourceTotals, compareCloseTotals, parseCloseObservations, type CloseComparison, type CloseObservation } from "../domain/daily-close";
import { chicagoToday, dateOnly, parseBusinessDate } from "../domain/money-dates";
import { collectionsAccess, recordAccountEvent } from "./access";
import { currentTenderRows, parseTenderInput, tenderCoverage, tenderKey, TENDER_SOURCES, type TenderEvidence, type TenderInput } from "../domain/cashier-evidence";

const REVIEW_EVENT = "SHADOW_DAILY_CLOSE_REVIEW";
type Db = Prisma.TransactionClient;

export function parseCloseDate(value: unknown, today = chicagoToday()) {
  const parsed = typeof value === "string" ? parseBusinessDate(value) : null;
  if (!parsed || parsed !== value || parsed > today) throw new CollectionsError("Choose today or a previous business date.");
  return parsed;
}

type ReviewPayload = {
  version: 1; fingerprint: string; date: string; status: "MATCHED" | "DIFFERENCES";
  observations: CloseObservation[]; comparison: CloseComparison[]; evidence: string; note: string;
};

function readReviewPayload(payload: Prisma.JsonValue): ReviewPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.version !== 1 || typeof payload.fingerprint !== "string" || typeof payload.date !== "string" || !Array.isArray(payload.observations) || !Array.isArray(payload.comparison) || typeof payload.evidence !== "string" || typeof payload.note !== "string" || (payload.status !== "MATCHED" && payload.status !== "DIFFERENCES")) return null;
  return payload as unknown as ReviewPayload;
}

export async function loadDailyCloseDay(db: Db, organizationId: string, date: string) {
  const entries = await db.ledgerTransaction.findMany({ where: { organizationId, contract: { organizationId }, effectiveDate: dateOnly(date) },
    orderBy: { id: "asc" }, select: { id: true, source: true, type: true, amountCents: true, contractId: true, accountId: true, effectiveDate: true, postedAt: true, referenceNumber: true, reversesTransactionId: true, idempotencyKey: true } });
  const fingerprint = createHash("sha256").update(JSON.stringify({ version: 1, date, entries })).digest("hex");
  const totals = closeSourceTotals(entries);
  const inventory = closeAccountingInventory(entries);
  const eventScope = { organizationId, accountId: null, type: REVIEW_EVENT, reason: date } as const;
  const [events, historyCount] = await Promise.all([
    db.collectionAccountEvent.findMany({ where: eventScope, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 51, select: { id: true, userId: true, occurredAt: true, after: true } }),
    db.collectionAccountEvent.count({ where: eventScope })
  ]);
  const history = events.map(event => {
    const data = readReviewPayload(event.after);
    if (!data) throw new CollectionsError("A saved close review has an unsupported format. Ask an administrator to review the audit record.", 409);
    return { id: event.id, userId: event.userId, recordedAt: event.occurredAt.toISOString(), ...data };
  });
  const latest = history[0] ?? null;
  return { date, fingerprint, totals, inventory, entryCount: entries.length, history: history.slice(0, 50), historyCount, latest, stale: Boolean(latest && latest.fingerprint !== fingerprint) };
}

export async function getDailyClose(actor: AuthenticatedUser | null, requestedDate?: string) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(requestedDate ?? chicagoToday());
  // The ledger is shadow-only. A snapshot read gives a consistent worksheet without locking any ledger entries.
  const data = await prisma.$transaction(async db => {
    const day = await loadDailyCloseDay(db, access.organizationId, date);
    return { ...day, cashier: await loadCashierEvidence(db, access.organizationId, day) };
  }, { isolationLevel: "RepeatableRead" });
  const staff = await prisma.user.findMany({ where: { id: { in: [...new Set([...data.history, ...data.cashier.tenderHistory, ...data.cashier.seals, ...data.cashier.rows].flatMap(row => row.userId ? [row.userId] : []))] }, appointmentLocationAccess: { some: { location: { organizationId: access.organizationId } } } }, select: { id: true, name: true } });
  const names = new Map(staff.map(row => [row.id, row.name]));
  const author = (id: string | null) => id ? names.get(id) ?? "Former staff" : "Unknown";
  return { ...data, history: data.history.map(row => ({ ...row, recordedBy: author(row.userId) })), cashier: {
    ...data.cashier,
    tenderHistory: data.cashier.tenderHistory.map(row => ({ ...row, recordedBy: author(row.userId) })),
    seals: data.cashier.seals.map(row => ({ ...row, recordedBy: author(row.userId) })),
  } };
}

export async function saveDailyCloseReview(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(input.date);
  if (input.confirmReview !== true) throw new CollectionsError("Confirm that the independent source reports were reviewed for this business date.");
  const evidence = typeof input.evidence === "string" ? input.evidence.trim() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (evidence.length < 5 || evidence.length > 1000) throw new CollectionsError("Identify the count sheets or reports checked (5 to 1,000 characters).");
  if (note.length > 1000) throw new CollectionsError("Keep the discrepancy or follow-up note within 1,000 characters.");
  let observations: CloseObservation[];
  try { observations = parseCloseObservations(input.observations, input.confirmBlankZero === true); }
  catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "The observed amounts are invalid."); }
  if (observations.length !== CLOSE_SOURCES.length) throw new CollectionsError("All sources must be checked.");
  if (typeof input.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.fingerprint) || !(input.expectedReviewId === null || typeof input.expectedReviewId === "string")) throw new CollectionsError("Reload the worksheet before saving.", 409);
  return prisma.$transaction(async db => {
    // Serialize review decisions for this organization/date. Ledger rows remain append-only and any later entry invalidates this review.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-close:${access.organizationId}:${date}`}))`;
    const data = await loadDailyCloseDay(db, access.organizationId, date);
    if (data.fingerprint !== input.fingerprint) throw new CollectionsError("Ledger activity changed after you opened the worksheet. Reload and review the updated totals.", 409);
    const comparison = compareCloseTotals(data.totals, observations);
    const status = closeReviewStatus(comparison);
    if (status === "DIFFERENCES" && note.length < 5) throw new CollectionsError("Explain the differences and record a follow-up action before closing this review.");
    // A transport retry of the same review does not append duplicate evidence.
    const payload: ReviewPayload = { version: 1, fingerprint: data.fingerprint, date, status, observations, comparison, evidence, note };
    if (data.latest && data.latest.userId === access.actor.id && data.latest.fingerprint === data.fingerprint && data.latest.status === status && data.latest.evidence === evidence && data.latest.note === note && CLOSE_SOURCES.every(source => {
      const current = observations.find(r => r.source === source), saved = data.latest!.observations.find(r => r.source === source);
      return current && saved && current.receivedCents === saved.receivedCents && current.reversedCents === saved.reversedCents;
    })) return { ok: true, duplicate: true, reviewId: data.latest.id, status, message: "This shadow review was already saved." };
    if ((data.latest?.id ?? null) !== input.expectedReviewId) throw new CollectionsError("Another reviewer saved this day. Reload before recording a new review.", 409);
    const event = await appendCloseEvent(db, access.organizationId, access.actor.id, REVIEW_EVENT, date, payload, data.latest?.id ?? null, data.latest?.recordedAt);
    return { ok: true, duplicate: false, reviewId: event.id, status, message: status === "MATCHED" ? "Shadow review saved: recorded and observed totals match." : "Shadow review saved with unresolved differences. Follow-up is required." };
  });
}

/** A management inventory for accountant mapping, not an official journal or provider import. */
export async function getDailyCloseDraftCsv(actor: AuthenticatedUser | null, requestedDate?: string) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(requestedDate ?? chicagoToday());
  const data = await prisma.$transaction(async db => {
    const day = await loadDailyCloseDay(db, access.organizationId, date);
    return { ...day, cashier: await loadCashierEvidence(db, access.organizationId, day) };
  }, { isolationLevel: "RepeatableRead" });
  const review = data.stale ? "STALE" : data.latest?.status ?? "NOT_REVIEWED";
  const header = "draft_only,business_date,source,ledger_entry_type,entry_count,recorded_amount_dollars,gl_mapping,shadow_review_status,shadow_seal_status";
  const rows = data.inventory.map(row => ["SHADOW_ONLY", date, row.source, row.type, row.count, (row.amountCents / 100).toFixed(2), "UNMAPPED_NOT_FOR_POSTING", review, data.cashier.sealStatus].join(","));
  await recordAccountEvent(prisma, { organizationId: access.organizationId, type: "SHADOW_DAILY_CLOSE_EXPORT", userId: access.actor.id, reason: date, after: { fingerprint: data.fingerprint, count: data.entryCount, review, shadowSealStatus: data.cashier.sealStatus } });
  return [header, ...rows].join("\r\n") + "\r\n";
}


const TENDER_EVENT = "SHADOW_TENDER_EVIDENCE";
const SEAL_EVENT = "SHADOW_DAY_SEAL";
type Day = Awaited<ReturnType<typeof loadDailyCloseDay>>;
type SealPayload = { version: 1; state: "SEALED" | "REOPENED"; date: string; ledgerFingerprint: string; tenderFingerprint: string; reviewId: string | null; note: string };
const tenderText = (value: unknown) => typeof value === "string" ? value.trim() : "";
function readTender(payload: Prisma.JsonValue): TenderEvidence {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new CollectionsError("A saved tender evidence record is unreadable.", 409);
  const d = payload as unknown as TenderEvidence;
  const fields = [d.receivedCents, d.reversedCents, d.openingCents, d.transfersInCents, d.transfersOutCents, d.closingCents, d.feeCents, d.settledCents];
  if (d.version !== 1 || !TENDER_SOURCES.includes(d.source) || d.key !== tenderKey(d.source, d.cashierId) || typeof d.date !== "string" || typeof d.reference !== "string" || typeof d.note !== "string" || typeof d.voided !== "boolean" || typeof d.noActivity !== "boolean" || !fields.every(Number.isSafeInteger)) throw new CollectionsError("A saved tender evidence record has an unsupported format.", 409);
  return d;
}
function readSeal(payload: Prisma.JsonValue): SealPayload {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new CollectionsError("A saved shadow seal is unreadable.", 409);
  const d = payload as unknown as SealPayload;
  if (d.version !== 1 || !["SEALED", "REOPENED"].includes(d.state) || typeof d.ledgerFingerprint !== "string" || typeof d.tenderFingerprint !== "string" || typeof d.note !== "string" || typeof d.date !== "string") throw new CollectionsError("A saved shadow seal has an unsupported format.", 409);
  return d;
}
async function eligibleCashiers(db: Db, organizationId: string, date: string) {
  const grants = await db.userLocationAccess.findMany({ where: { location: { organizationId }, validFrom: { lte: dateOnly(date) }, OR: [{ validTo: null }, { validTo: { gte: dateOnly(date) } }] },
    select: { user: { select: { id: true, name: true } } } });
  return [...new Map(grants.map(grant => [grant.user.id, grant.user])).values()].sort((a, b) => a.name.localeCompare(b.name));
}
async function loadCashierEvidence(db: Db, organizationId: string, day: Day) {
  const date = day.date;
  const [tenderEvents, sealEvents, cashiers] = await Promise.all([
    db.collectionAccountEvent.findMany({ where: { organizationId, type: TENDER_EVENT, accountId: null, reason: date }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, userId: true, occurredAt: true, after: true } }),
    db.collectionAccountEvent.findMany({ where: { organizationId, type: SEAL_EVENT, accountId: null, reason: date }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 50, select: { id: true, userId: true, occurredAt: true, after: true } }),
    eligibleCashiers(db, organizationId, date)
  ]);
  const tenderHistory = tenderEvents.map(e => ({ ...readTender(e.after), id: e.id, userId: e.userId, recordedAt: e.occurredAt.toISOString() }));
  const rows = currentTenderRows(tenderHistory);
  const fingerprint = createHash("sha256").update(JSON.stringify({ date, version: 1, evidenceIds: rows.map(r => r.id) })).digest("hex");
  const seals = sealEvents.map(e => ({ ...readSeal(e.after), id: e.id, userId: e.userId, recordedAt: e.occurredAt.toISOString() }));
  const seal = seals[0] ?? null;
  const sealStatus = !seal ? "OPEN" as const : seal.state === "REOPENED" ? "REOPENED" as const :
    seal.ledgerFingerprint !== day.fingerprint || seal.tenderFingerprint !== fingerprint || seal.reviewId !== day.latest?.id ? "STALE" as const : "SEALED" as const;
  const coverage = tenderCoverage(rows, day.latest?.observations ?? []);
  const canSeal = Boolean(day.latest?.status === "MATCHED" && !day.stale && coverage.every(r => r.complete));
  return { rows, fingerprint, sealStatus, seal, seals, cashiers, canSeal, coverage, tenderHistory: tenderHistory.slice(0, 50), tenderHistoryCount: tenderHistory.length };
}

async function appendCloseEvent(db: Db, organizationId: string, actorId: string, type: string, date: string, after: unknown, previousId: string | null, latestAt?: string) {
  // The per-day transaction lock establishes revision order; do not use the transaction start timestamp.
  return db.collectionAccountEvent.create({ data: { organizationId, accountId: null, userId: actorId, type, reason: date,
    occurredAt: new Date(Math.max(Date.now(), latestAt ? new Date(latestAt).getTime() + 1 : 0)),
    before: { previousId }, after: JSON.parse(JSON.stringify(after)) as Prisma.InputJsonValue } });
}

export async function saveTenderEvidence(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(input.date);
  if (!(input.expectedEvidenceId === null || typeof input.expectedEvidenceId === "string")) throw new CollectionsError("Reload the tender evidence page first.", 409);
  const voiding = input.action === "VOID_TENDER";
  let parsed: TenderInput | null = null;
  if (!voiding) {
    try { parsed = parseTenderInput(input); }
    catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid tender evidence."); }
  }
  const voidReason = tenderText(input.note);
  if (voiding && (voidReason.length < 5 || voidReason.length > 1000 || input.confirmEvidence !== true)) throw new CollectionsError("Explain and confirm why the tender evidence should be voided.");
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-close:${access.organizationId}:${date}`}))`;
    const day = await loadDailyCloseDay(db, access.organizationId, date);
    const data = await loadCashierEvidence(db, access.organizationId, day);
    const key = parsed ? tenderKey(parsed.source, parsed.cashierId) : tenderText(input.key);
    const prior = data.rows.find(row => row.key === key);
    let payload: TenderEvidence;
    if (voiding) {
      if (!prior) throw new CollectionsError("This evidence no longer exists.", 404);
      const record = Object.fromEntries(Object.entries(prior).filter(([k]) => !["id", "userId", "recordedAt"].includes(k))) as TenderEvidence;
      // Retain the complete original evidence in history; this row marks it void.
      payload = { ...record, note: voidReason, voided: true };
    } else {
      payload = { ...parsed!, version: 1, key, date, voided: false };
    }
    if (prior && prior.userId === access.actor.id) {
      if (Object.entries(payload).every(([k, value]) => prior[k as keyof TenderEvidence] === value)) return { ok: true, duplicate: true, message: "This tender evidence was already saved." };
    }
    if ((prior?.id ?? null) !== input.expectedEvidenceId) throw new CollectionsError("Another reviewer changed this tender evidence. Reload before saving.", 409);
    if (voiding && prior?.voided) throw new CollectionsError("This evidence is already voided.", 409);
    if (!voiding) {
      if (prior && parsed!.note.length < 5) throw new CollectionsError("Explain why this evidence is being corrected or restored.");
      if (parsed!.cashierId && !data.cashiers.some(c => c.id === parsed!.cashierId)) throw new CollectionsError("Choose a cashier with company access on this date.");
      const others = data.rows.filter(row => !row.voided && row.key !== key && row.source === parsed!.source);
      if (others.some(row => row.noActivity) || (parsed!.noActivity && others.length)) throw new CollectionsError("Void the conflicting no-activity or active drawer evidence first.");
      if (others.some(row => row.reference.toLowerCase() === parsed!.reference.toLowerCase())) throw new CollectionsError("This reference is already used for another drawer on this day. Identify the individual count sheet.");
    }
    await appendCloseEvent(db, access.organizationId, access.actor.id, TENDER_EVENT, date, payload, prior?.id ?? null, data.tenderHistory[0]?.recordedAt);
    return { ok: true, duplicate: false, message: voiding ? "Tender evidence voided; earlier evidence remains in history." : "Independent tender evidence saved; no customer payment was posted." };
  });
}

export async function saveShadowSeal(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(input.date);
  if (!(input.expectedSealId === null || typeof input.expectedSealId === "string") || input.confirmEvidence !== true) throw new CollectionsError("Confirm the seal action from the current worksheet.");
  const note = tenderText(input.note), reopening = input.action === "REOPEN_SHADOW_DAY";
  if (note.length > 1000 || (reopening && note.length < 5)) throw new CollectionsError("Provide a reason when reopening (5-1,000 characters).");
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-close:${access.organizationId}:${date}`}))`;
    const day = await loadDailyCloseDay(db, access.organizationId, date);
    const data = await loadCashierEvidence(db, access.organizationId, day);
    if (input.ledgerFingerprint !== day.fingerprint || input.tenderFingerprint !== data.fingerprint || input.expectedReviewId !== (day.latest?.id ?? null)) throw new CollectionsError("The close review or tender evidence changed. Reload before continuing.", 409);
    const state = reopening ? "REOPENED" as const : "SEALED" as const;
    if (data.seal?.state === state && data.seal.userId === access.actor.id && data.seal.note === note && data.seal.ledgerFingerprint === day.fingerprint && data.seal.tenderFingerprint === data.fingerprint && data.seal.reviewId === (day.latest?.id ?? null)) return { ok: true, duplicate: true, message: reopening ? "Shadow review already reopened." : "This shadow review is already sealed." };
    if ((data.seal?.id ?? null) !== input.expectedSealId) throw new CollectionsError("Another reviewer changed this day's seal.", 409);
    if (reopening) {
      if (!data.seal || data.seal.state !== "SEALED") throw new CollectionsError("Only a previously sealed day can be reopened.", 409);
    } else {
      if (!data.canSeal) throw new CollectionsError("Save a current matched daily review and complete all four tender evidence checks before sealing.", 409);
      if (data.sealStatus === "SEALED") throw new CollectionsError("Reopen the current seal before making a new one.", 409);
    }
    const payload: SealPayload = { version: 1, state, date, ledgerFingerprint: day.fingerprint, tenderFingerprint: data.fingerprint, reviewId: day.latest?.id ?? null, note };
    await appendCloseEvent(db, access.organizationId, access.actor.id, SEAL_EVENT, date, payload, data.seal?.id ?? null, data.seal?.recordedAt);
    return { ok: true, duplicate: false, message: reopening ? "Shadow review reopened; past seal remains in history." : "Shadow review sealed. This is a point-in-time review, not a ledger lock." };
  });
}
