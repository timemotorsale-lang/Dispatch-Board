import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { CollectionsError } from "../config/permissions";
import { buildStandaloneRegister, prepareStandaloneReview, STANDALONE_TENDERS, type EvidenceRow } from "../domain/standalone-close";
import { chicagoToday, toYmd } from "../domain/money-dates";
import { parseCloseDate } from "./daily-close-service";
import { collectionsAccess, recordAccountEvent } from "./access";

type Db = Prisma.TransactionClient;
const REVIEW = "STANDALONE_CLOSE_REVIEW";
const MAX_EVENTS = 50_000;
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
type Review = ReturnType<typeof prepareStandaloneReview> & { version: 1; date: string; fingerprint: string; previousReviewId: string | null; entries: EvidenceRow[] };
function readReview(value: unknown, date: string): Review {
  const row = value as Review | null;
  if (!row || row.version !== 1 || row.date !== date || !/^[a-f0-9]{64}$/.test(row.fingerprint) || !Array.isArray(row.entries) || !Array.isArray(row.classifications) || !Array.isArray(row.comparison) || !Array.isArray(row.observations) || typeof row.evidence !== "string" || typeof row.note !== "string" || !["MATCHED", "DIFFERENCES"].includes(row.status)) throw new CollectionsError("The stored standalone review is unreadable. Ask a manager to review its audit evidence.", 409);
  if (row.classifications.some(c => !c || !STANDALONE_TENDERS.includes(c.tender) || typeof c.id !== "string")) throw new CollectionsError("Stored tender classifications are invalid.", 409);
  // An audit snapshot must remain internally consistent even after today's source evidence changes.
  try {
    if (row.entries.some(entry => !entry || typeof entry.id !== "string" || typeof entry.openingId !== "string" || entry.opening?.status !== "OPEN" || !["PAYMENT", "RETURNED_PAYMENT"].includes(entry.type) || entry.effectiveDate !== date || !Number.isSafeInteger(entry.amountCents) || entry.amountCents <= 0 || typeof entry.reference !== "string" || typeof entry.evidence !== "string")) throw new Error("Invalid snapshot row");
    if (row.observations.length !== STANDALONE_TENDERS.length || new Set(row.observations.map(o => o.tender)).size !== STANDALONE_TENDERS.length || row.observations.some(o => !STANDALONE_TENDERS.includes(o.tender) || !Number.isSafeInteger(o.receivedCents) || !Number.isSafeInteger(o.returnedCents) || o.receivedCents < 0 || o.returnedCents < 0)) throw new Error("Invalid observations");
    const result = prepareStandaloneReview(row.entries, { classifications: Object.fromEntries(row.classifications.map(c => [c.id, c.tender])), observations: Object.fromEntries(row.observations.map(o => [o.tender, { received: (o.receivedCents / 100).toFixed(2), returned: (o.returnedCents / 100).toFixed(2) }])), confirmReview: true, evidence: row.evidence, note: row.note });
    if (hash(result.classifications) !== hash(row.classifications) || hash(result.observations) !== hash(row.observations) || hash(result.comparison) !== hash(row.comparison) || result.status !== row.status) throw new Error("Inconsistent saved review");
  } catch { throw new CollectionsError("The saved standalone review has inconsistent evidence. Ask a manager to review the audit history.", 409); }
  return row;
}
export async function loadStandaloneClose(db: Db, org: string, date: string) {
  // Inspect all standalone events, including undated/invalid entries and returns on later dates. Never silently truncate.
  const events = await db.collectionAccountEvent.findMany({ where: { organizationId: org, type: "STANDALONE_LEDGER_ENTRY" }, orderBy: { id: "asc" }, take: MAX_EVENTS + 1, select: { id: true, userId: true, accountId: true, occurredAt: true, after: true } });
  if (events.length > MAX_EVENTS) throw new CollectionsError("Standalone evidence exceeds the register's supported review capacity. Ask an administrator to arrange a paged integrity review; no partial totals were returned.", 409);
  const openingIds = [...new Set(events.flatMap(e => { const row = e.after as { openingId?: unknown } | null; return typeof row?.openingId === "string" ? [row.openingId] : []; }))];
  const openings = await db.collectionContractOpening.findMany({ where: { organizationId: org, id: { in: openingIds } }, select: { id: true, reference: true, identity: true, status: true, attachedAccountId: true, contractDate: true, confirmationHash: true, attachedAccount: { select: { organizationId: true } } } });
  let raw: ReturnType<typeof buildStandaloneRegister>;
  try { raw = buildStandaloneRegister(date, events.map(row => ({ id: row.id, userId: row.userId, after: row.after, recordedAt: row.occurredAt.toISOString() })), openings.map(row => ({ id: row.id, reference: row.reference, customer: (row.identity as { customerName?: string } | null)?.customerName ?? "Unidentified customer", status: row.attachedAccount && row.attachedAccount.organizationId !== org ? "INVALID" : row.status, attachedAccountId: row.attachedAccountId, contractDate: toYmd(row.contractDate)!, confirmationHash: row.confirmationHash })), chicagoToday()); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Standalone evidence could not be reviewed.", 409); }
  const { related, openingStates, ...register } = raw;
  const dayIds = new Set(related.map(e => e.id));
  for (const event of events) if (dayIds.has(event.id) && event.accountId !== null) register.issues.push(`Evidence ${event.id}: unexpectedly linked directly to an account.`);
  const fingerprint = hash({ version: 1, date, related, openingStates, issues: register.issues });
  const scope = { organizationId: org, type: REVIEW, reason: date, accountId: null } as const;
  const historyRows = await db.collectionAccountEvent.findMany({ where: scope, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 51, select: { id: true, userId: true, occurredAt: true, after: true } });
  const historyCount = await db.collectionAccountEvent.count({ where: scope });
  const history = historyRows.slice(0, 50).map(event => ({ ...readReview(event.after, date), id: event.id, userId: event.userId, recordedAt: event.occurredAt.toISOString() }));
  const latest = history[0] ?? null;
  return { date, ...register, fingerprint, latest, history, historyCount, stale: Boolean(latest && latest.fingerprint !== fingerprint) };
}
export async function getStandaloneClose(actor: AuthenticatedUser | null, requestedDate?: string) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  return prisma.$transaction(db => loadStandaloneClose(db, access.organizationId, parseCloseDate(requestedDate ?? chicagoToday())), { isolationLevel: "RepeatableRead", timeout: 30_000 });
}
export async function saveStandaloneClose(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), date = parseCloseDate(input.date);
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const day = await loadStandaloneClose(db, access.organizationId, date);
    if (day.issues.length) throw new CollectionsError("Resolve the register integrity exceptions before recording a review.", 409);
    if (day.fingerprint !== input.fingerprint) throw new CollectionsError("Standalone evidence changed. Refresh and compare the current register before saving.", 409);
    let review: ReturnType<typeof prepareStandaloneReview>;
    try { review = prepareStandaloneReview(day.openRows, input); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Review is invalid."); }
    const payload: Review = { version: 1, date, fingerprint: day.fingerprint, previousReviewId: day.latest?.id ?? null, entries: day.openRows, ...review };
    const prior = day.latest;
    if (prior && prior.userId === access.actor.id && prior.fingerprint === day.fingerprint && hash(prior.classifications) === hash(review.classifications) && hash(prior.observations) === hash(review.observations) && prior.evidence === review.evidence && prior.note === review.note) return { ok: true, message: "This review was already recorded.", reviewId: prior.id };
    if (input.expectedReviewId !== (prior?.id ?? null)) throw new CollectionsError("Another manager reviewed this date. Refresh before saving a new review.", 409);
    // Monotonic event timestamp under organization lock, even for rapid identical-clock writes.
    const occurredAt = new Date(Math.max(Date.now(), prior ? Date.parse(prior.recordedAt) + 1 : 0));
    const event = await db.collectionAccountEvent.create({ data: { organizationId: access.organizationId, accountId: null, type: REVIEW, userId: access.actor.id, reason: date, occurredAt, after: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue } });
    return { ok: true, message: review.status === "MATCHED" ? "Standalone evidence review saved. Totals match." : "Review saved with unresolved differences. Follow-up is required.", reviewId: event.id };
  }, { timeout: 30_000 });
}
function csvCell(value: unknown) { const raw = String(value ?? ""); return `"${(/^[\s]*[=+\-@\t\r\n]/.test(raw) ? "'" + raw : raw).replaceAll('"', '""')}"`; }
export async function getStandaloneCloseCsv(actor: AuthenticatedUser | null, requestedDate?: string) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), date = parseCloseDate(requestedDate ?? chicagoToday());
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const day = await loadStandaloneClose(db, access.organizationId, date), review = day.latest;
    if (!review || day.stale || day.issues.length) throw new CollectionsError("A current review without integrity exceptions is required before exporting this inventory.", 409);
    const classifications = new Map(review.classifications.map(row => [row.id, row.tender]));
    if (day.openRows.length !== classifications.size || day.openRows.some(row => !classifications.has(row.id))) throw new CollectionsError("Stored tender classifications do not match the current register.", 409);
    const fields = ["scope", "effective_date", "opening_id", "event_id", "entry_type", "tender", "amount_dollars", "source_reference", "return_of", "review_status", "review_id", "accounting_status"];
    const rows = day.openRows.map(row => ["STANDALONE_SHADOW_ONLY", date, row.openingId, row.id, row.type, classifications.get(row.id), (row.amountCents / 100).toFixed(2), row.reference, row.reversesTransactionId, review.status, review.id, "UNMAPPED_NOT_FOR_POSTING"].map(csvCell).join(","));
    await recordAccountEvent(db, { organizationId: access.organizationId, type: "STANDALONE_CLOSE_EXPORT", userId: access.actor.id, reason: date, after: { reviewId: review.id, fingerprint: day.fingerprint, count: day.openRows.length, status: review.status } });
    return [fields.join(","), ...rows].join("\r\n") + "\r\n";
  }, { timeout: 30_000 });
}


