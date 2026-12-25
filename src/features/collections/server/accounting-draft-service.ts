import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { draftComponents, pairedDraft, shadowJournalCsv, validateGlAccounts, type AccountMapping } from "../domain/accounting-draft";
import { chicagoToday, dateOnly } from "../domain/money-dates";
import { collectionsAccess, recordAccountEvent } from "./access";
import { loadDailyCloseDay, parseCloseDate } from "./daily-close-service";
import { hasRecordedLedgerProvenance } from "./reconciliation-service";
import { loadSourceEvidence } from "./source-evidence";

type Db = Prisma.TransactionClient;
const MAPPING_EVENT = "SHADOW_GL_MAPPING_APPROVED";
const EXPORT_EVENT = "SHADOW_GL_DRAFT_EXPORTED";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const select = { id: true, accountId: true, contractId: true, organizationId: true, type: true, source: true, amountCents: true, effectiveDate: true, postedAt: true,
  referenceNumber: true, idempotencyKey: true, reversesTransactionId: true, contract: { select: { accountId: true, accountType: true, calcMethod: true } }, allocations: { orderBy: { id: "asc" }, select: { bucket: true, amountCents: true } }
} as const satisfies Prisma.LedgerTransactionSelect;

type Row = Prisma.LedgerTransactionGetPayload<{ select: typeof select }>;
type MappingPayload = Omit<AccountMapping, "id"> & { version: 1; previousMappingId: string | null; requestToken: string };
function readMapping(row: { id: string; reason: string; after: Prisma.JsonValue; occurredAt: Date; userId: string | null }) {
  const p = row.after;
  if (!p || typeof p !== "object" || Array.isArray(p) || p.version !== 1 || p.key !== row.reason || typeof p.debit !== "string" || typeof p.credit !== "string" || typeof p.evidence !== "string" || !p.evidence.trim() || typeof p.requestToken !== "string" || !(p.previousMappingId === null || typeof p.previousMappingId === "string") || typeof p.effectiveFrom !== "string")
    throw new CollectionsError("An existing GL mapping has an unsupported audit format. Review its audit history.", 409);
  try { validateGlAccounts(p.debit, p.credit); parseCloseDate(p.effectiveFrom); } catch { throw new CollectionsError("An existing GL mapping is invalid. Review its audit history.", 409); }
  return { ...(p as unknown as MappingPayload), id: row.id, userId: row.userId, recordedAt: row.occurredAt.toISOString() };
}
const scopedDay = (organizationId: string, date: string) => ({ organizationId, contract: { organizationId, account: { organizationId } }, effectiveDate: dateOnly(date) });

async function loadDraft(db: Db, organizationId: string, date: string) {
  const day = await loadDailyCloseDay(db, organizationId, date);
  const rows = await db.ledgerTransaction.findMany({ where: scopedDay(organizationId, date), orderBy: { id: "asc" }, select });
  const originalIds = [...new Set(rows.flatMap(r => r.reversesTransactionId ? [r.reversesTransactionId] : []))].sort();
  const originals = originalIds.length ? await db.ledgerTransaction.findMany({ where: { id: { in: originalIds }, organizationId, contract: { organizationId, account: { organizationId } } }, orderBy: { id: "asc" }, select }) : [];
  const reversalCounts = originalIds.length ? await db.ledgerTransaction.groupBy({ by: ["reversesTransactionId"], where: { organizationId, reversesTransactionId: { in: originalIds } }, _count: { _all: true } }) : [];
  const counts = new Map(reversalCounts.map(r => [r.reversesTransactionId, r._count._all]));
  const byId = new Map(originals.map(r => [r.id, r]));
  const evidence = await loadSourceEvidence(db, organizationId, [...new Set([...rows, ...originals].map(r => r.accountId))]);
  const proven = (r: Row) => !r.idempotencyKey?.startsWith("shadow:") && (hasRecordedLedgerProvenance(r, r.contractId) || evidence.active.has(r.id));
  const entries = rows.map(r => {
    const original = r.reversesTransactionId ? byId.get(r.reversesTransactionId) : undefined;
    return { id: r.id, amountCents: r.amountCents, accountType: r.contract.accountType, calcMethod: r.contract.calcMethod, source: r.source, type: r.type, allocations: r.allocations,
      provenance: proven(r) && r.accountId === r.contract.accountId,
      reversal: original ? { id: original.id, source: original.source, type: original.type, amountCents: original.amountCents, allocations: original.allocations,
        valid: original.accountId === r.accountId && original.contractId === r.contractId && original.accountId === original.contract.accountId && counts.get(original.id) === 1 && original.effectiveDate <= r.effectiveDate && proven(original) } : undefined };
  });
  const { components, blockers } = draftComponents(entries);
  if (day.entryCount !== rows.length) blockers.push({ entryId: "day", reason: "Some activity has inconsistent account / organization links. Resolve these records before generating a draft." });
  const keys = [...new Set(components.map(c => c.key))].sort();
  const events = keys.length ? await db.collectionAccountEvent.findMany({ where: { organizationId, accountId: null, type: MAPPING_EVENT, reason: { in: keys } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, reason: true, after: true, occurredAt: true, userId: true } }) : [];
  const revisions = events.map(readMapping);
  const applicable = keys.flatMap(key => { const m = revisions.find(r => r.key === key && r.effectiveFrom <= date); return m ? [m] : []; });
  const journal = pairedDraft(components, applicable);
  const categories = keys.map(key => {
    const parts = components.filter(c => c.key === key);
    const { accountType, calcMethod, source, type, bucket } = parts[0];
    return { key, accountType, calcMethod, source, type, bucket, count: parts.length, amountCents: parts.reduce((sum, c) => sum + c.amountCents, 0),
      mapping: applicable.find(r => r.key === key) ?? null, latest: revisions.find(r => r.key === key) ?? null, revisionCount: revisions.filter(r => r.key === key).length, history: revisions.filter(r => r.key === key).map(({ id, effectiveFrom, debit, credit, evidence, recordedAt }) => ({ id, effectiveFrom, debit, credit, evidence, recordedAt })) };
  });
  const token = hash({ date, rows, originals, reversalCounts: [...counts.entries()].sort(), evidenceIds: [...rows, ...originals].map(r => [r.id, evidence.active.get(r.id)?.id ?? null]), day: day.fingerprint, closeReview: day.latest?.id ?? null, revisions: revisions.map(r => r.id) });
  const closeMatched = !day.stale && day.latest?.status === "MATCHED";
  const ready = Boolean(closeMatched && rows.length && !blockers.length && !journal.unmapped.length && journal.balanced && journal.lines.length);
  return { date, token, entryCount: day.entryCount, closeReviewId: day.latest?.id ?? null, closeMatched, closeStale: day.stale, categories, blockers: blockers.map(b => ({ ...b, accountId: rows.find(r => r.id === b.entryId)?.accountId ?? null })), ready, journal };
}

export async function getAccountingDraft(actor: AuthenticatedUser | null, requestedDate?: string) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(requestedDate ?? chicagoToday());
  return prisma.$transaction(db => loadDraft(db, access.organizationId, date), { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

export async function saveAccountingMapping(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(input.date), key = typeof input.key === "string" ? input.key : "";
  if (!key || key.length > 160 || typeof input.token !== "string" || !/^[a-f0-9]{64}$/.test(input.token) || !(input.expectedMappingId === null || typeof input.expectedMappingId === "string")) throw new CollectionsError("Reload the accounting worksheet before saving.", 409);
  if (input.confirmAccountant !== true) throw new CollectionsError("Confirm that an accountant approved these exact debit/credit accounts and ledger treatment.");
  const evidence = typeof input.evidence === "string" ? input.evidence.trim() : "";
  if (evidence.length < 5 || evidence.length > 1000) throw new CollectionsError("Record the accountant name and approval reference (5–1,000 characters).");
  let accounts: { debit: string; credit: string };
  try { accounts = validateGlAccounts(input.debit, input.credit); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid GL accounts."); }
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-gl-mapping:${access.organizationId}`}))`;
    const data = await loadDraft(db, access.organizationId, date), category = data.categories.find(c => c.key === key);
    if (!category) throw new CollectionsError("The selected category no longer appears in this day.", 409);
    const latest = category.latest;
    if (latest?.userId === access.actor.id && latest.requestToken === input.token && latest.previousMappingId === input.expectedMappingId && latest.effectiveFrom === date && latest.debit === accounts.debit && latest.credit === accounts.credit && latest.evidence === evidence)
      return { ok: true, duplicate: true, message: "That mapping approval is already recorded.", mappingId: latest.id };
    if (data.token !== input.token || (latest?.id ?? null) !== input.expectedMappingId) throw new CollectionsError("Activity, review or mapping changed. Refresh the worksheet and review before saving.", 409);
    if (latest && latest.effectiveFrom > date) throw new CollectionsError("A later effective mapping already exists. Review the latest effective day; earlier drafts cannot be silently recoded.", 409);
    const payload: MappingPayload = { version: 1, key, ...accounts, evidence, effectiveFrom: date, previousMappingId: latest?.id ?? null, requestToken: input.token };
    if ((await loadDraft(db, access.organizationId, date)).token !== data.token) throw new CollectionsError("Activity or evidence changed during the mapping review. Refresh before saving.", 409);
    // The mapping advisory lock serializes writers; use a monotonic recorded-at time after taking it.
    const occurredAt = new Date(Math.max(Date.now(), latest ? new Date(latest.recordedAt).getTime() + 1 : 0));
    const event = await db.collectionAccountEvent.create({ data: { organizationId: access.organizationId, accountId: null, type: MAPPING_EVENT, userId: access.actor.id, reason: key, occurredAt, before: { mappingId: latest?.id ?? null }, after: payload } });
    return { ok: true, duplicate: false, message: "Accountant mapping approval recorded. No GL posting occurred.", mappingId: event.id };
  }, { timeout: 30_000 });
}

/** A snapshot-bound export only, never a provider file or posting command. */
export async function exportAccountingDraft(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY");
  const date = parseCloseDate(input.date);
  if (typeof input.token !== "string" || !/^[a-f0-9]{64}$/.test(input.token) || input.confirmShadow !== true) throw new CollectionsError("Review the current draft and acknowledge its internal-only purpose before exporting.");
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-gl-mapping:${access.organizationId}`}))`;
    const data = await loadDraft(db, access.organizationId, date);
    if (data.token !== input.token) throw new CollectionsError("Ledger, source evidence, daily review or mapping changed. Refresh before exporting.", 409);
    if (!data.ready || !data.closeReviewId) throw new CollectionsError("Resolve the blockers, map every category and complete a current matched daily review before export.", 409);
    // ReadCommitted under the GL lock avoids stale approval snapshots after waiting; repeat the
    // full independent source computation before releasing an exact point-in-time artifact.
    if ((await loadDraft(db, access.organizationId, date)).token !== data.token) throw new CollectionsError("Activity or evidence changed during export. Refresh before retrying.", 409);
    const csv = shadowJournalCsv(date, data.token, data.closeReviewId, data.journal.lines);
    // Duplicate download of the same reviewed artifact is safe and does not duplicate an audit approval.
    const prior = await db.collectionAccountEvent.findFirst({ where: { organizationId: access.organizationId, accountId: null, type: EXPORT_EVENT, reason: date, userId: access.actor.id, after: { path: ["token"], equals: data.token } }, select: { id: true } });
    if (!prior) await recordAccountEvent(db, { organizationId: access.organizationId, type: EXPORT_EVENT, userId: access.actor.id, reason: date, after: { token: data.token, reviewId: data.closeReviewId, mappingIds: [...new Set(data.journal.lines.map(l => l.mappingId))], lineCount: data.journal.lines.length, debitCents: data.journal.debitCents, creditCents: data.journal.creditCents, csvSha256: createHash("sha256").update(csv).digest("hex"), internalOnly: true } });
    return csv;
  }, { timeout: 30_000 });
}
