import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { pairedDraft, validateGlAccounts, type AccountMapping, type DraftEntry } from "../domain/accounting-draft";
import { standaloneComponents, standaloneDraftEntries, standaloneJournalCsv } from "../domain/standalone-accounting";
import { chicagoToday } from "../domain/money-dates";
import type { StandaloneTender } from "../domain/standalone-close";
import { collectionsAccess, recordAccountEvent } from "./access";
import { saved, readStandaloneEntries } from "./contract-opening";
import { parseCloseDate } from "./daily-close-service";
import { assertShadowPostingOpen, lockShadowPostingWrites, getShadowPostingFreeze, frozenPostingReason } from "./period-control";
import { loadStandaloneClose } from "./standalone-close-service";

type Db = Prisma.TransactionClient;
const MAPPING = "STANDALONE_GL_MAPPING_APPROVED", EXPORT = "STANDALONE_GL_DRAFT_EXPORTED";
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
type MappingPayload = Omit<AccountMapping, "id"> & { version: 1; previousMappingId: string | null; requestToken: string };
function readMapping(row: { id: string; reason: string; after: Prisma.JsonValue; userId: string | null; occurredAt: Date }) {
  const p = row.after;
  if (!p || typeof p !== "object" || Array.isArray(p) || p.version !== 1 || p.key !== row.reason || typeof p.debit !== "string" || typeof p.credit !== "string" || typeof p.evidence !== "string" || !p.evidence.trim() || typeof p.requestToken !== "string" || !(p.previousMappingId === null || typeof p.previousMappingId === "string") || typeof p.effectiveFrom !== "string") throw new CollectionsError("Standalone GL mapping evidence is unreadable. Review the audit history.", 409);
  try { validateGlAccounts(p.debit, p.credit); parseCloseDate(p.effectiveFrom); } catch { throw new CollectionsError("Standalone GL mapping evidence is invalid. Review the audit history.", 409); }
  return { ...(p as unknown as MappingPayload), id: row.id, userId: row.userId, recordedAt: row.occurredAt.toISOString() };
}

async function loadStandaloneDraft(db: Db, org: string, date: string) {
  const day = await loadStandaloneClose(db, org, date), currentCloseId = day.latest?.id ?? null;
  const closeMatched = Boolean(day.latest?.status === "MATCHED" && !day.stale && !day.issues.length);
  const frozen = await getShadowPostingFreeze(db, org);
  const blockers = day.issues.map(reason => ({ entryId: "day", reason }));
  if (!closeMatched && day.openRows.length) blockers.push({ entryId: "day", reason: "Record a current matched standalone daily review before mapping or exporting." });
  const openingByEntry = Object.fromEntries(day.openRows.map(e => [e.id, e.openingId]));
  const grouped = new Map<string, typeof day.openRows>();
  for (const e of day.openRows) { const rows = grouped.get(e.openingId); if (rows) rows.push(e); else grouped.set(e.openingId, [e]); }
  const tenders = new Map<string, StandaloneTender>();
  if (closeMatched && day.latest) for (const c of day.latest.classifications) tenders.set(c.id, c.tender);
  const sources = new Map<string, { fingerprint: string; reviewId: string | null }>();
  sources.set(date, { fingerprint: day.fingerprint, reviewId: currentCloseId });
  const replaySources: { openingId: string; confirmationHash: string; history: unknown; sourceIssue?: string }[] = [];
  const entries: DraftEntry[] = [];
  if (closeMatched) {
    const openings = await db.collectionContractOpening.findMany({ where: { organizationId: org, id: { in: [...grouped.keys()] }, status: "OPEN", attachedAccountId: null }, orderBy: { id: "asc" } });
    const byId = new Map(openings.map(o => [o.id, o]));
    for (const [openingId, selected] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const opening = byId.get(openingId);
      if (!opening) { for (const e of selected) blockers.push({ entryId: e.id, reason: "This opening is unavailable or has already been attached. Do not combine the ledgers." }); continue; }
      try {
        const contract = saved(opening), history = await readStandaloneEntries(db, org, openingId);
        replaySources.push({ openingId, confirmationHash: opening.confirmationHash, history });
        const events = new Map(history.map(h => [h.id, h]));
        if (selected.some(e => { const h = events.get(e.id); return !h || h.type !== e.type || h.amountCents !== e.amountCents || h.effectiveDate !== e.effectiveDate || h.postedAt !== e.recordedAt || h.reversesTransactionId !== e.reversesTransactionId || h.reference !== e.reference || h.evidence !== e.evidence; })) throw new Error("Payment evidence no longer matches its daily review.");
        // Reversal categories identify the original tender only when the original
        // day's independent reconciliation remains current. Reuse the day read.
        for (const e of selected) {
          if (!e.reversesTransactionId) continue;
          const original = events.get(e.reversesTransactionId);
          if (!original || sources.has(original.effectiveDate)) continue;
          if (sources.size >= 21) throw new Error("More than 20 prior return dates need review; arrange a paged accounting review. No partial journal is exported.");
          const prior = await loadStandaloneClose(db, org, original.effectiveDate);
          sources.set(prior.date, { fingerprint: prior.fingerprint, reviewId: prior.latest?.id ?? null });
          if (prior.latest?.status === "MATCHED" && !prior.stale && !prior.issues.length) for (const c of prior.latest.classifications) tenders.set(c.id, c.tender);
        }
        const result = standaloneDraftEntries(contract, history, selected.map(e => e.id), tenders, date);
        entries.push(...result.entries);
        blockers.push(...result.blockers);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Cannot verify the signed history.";
        replaySources.push({ openingId, confirmationHash: opening.confirmationHash, history: null, sourceIssue: reason });
        for (const e of selected) blockers.push({ entryId: e.id, reason });
      }
    }
  }
  const components = standaloneComponents(entries); blockers.push(...components.blockers);
  const keys = [...new Set(components.components.map(c => c.key))].sort();
  const events = keys.length ? await db.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: null, type: MAPPING, reason: { in: keys } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 10_001, select: { id: true, reason: true, after: true, userId: true, occurredAt: true } }) : [];
  if (events.length > 10_000) throw new CollectionsError("Standalone mapping history exceeds review capacity. No partial mapping history is applicable.", 409);
  const revisions = events.map(readMapping);
  for (const key of keys) {
    const chain = revisions.filter(r => r.key === key);
    if (chain.some((r, index) => r.previousMappingId !== (chain[index + 1]?.id ?? null) || (chain[index + 1] && r.effectiveFrom < chain[index + 1].effectiveFrom))) throw new CollectionsError("Standalone GL mapping history is inconsistent. Review the full audit chain.", 409);
  }
  const applicable = keys.flatMap(key => { const mapping = revisions.find(r => r.key === key && r.effectiveFrom <= date); return mapping ? [mapping] : []; });
  const journal = pairedDraft(components.components, applicable);
  const categories = keys.map(key => {
    const parts = components.components.filter(c => c.key === key);
    const { accountType, calcMethod, source, type, bucket } = parts[0];
    return { key, accountType, calcMethod, source, type, bucket, count: parts.length, amountCents: parts.reduce((n, p) => n + p.amountCents, 0), mapping: applicable.find(r => r.key === key) ?? null, latest: revisions.find(r => r.key === key) ?? null, history: revisions.filter(r => r.key === key).map(({ id, effectiveFrom, debit, credit, evidence, recordedAt }) => ({ id, effectiveFrom, debit, credit, evidence, recordedAt })) };
  });
  const recorded = day.openRows.reduce((n, e) => n + e.amountCents, 0), componentTotal = components.components.reduce((n, e) => n + e.amountCents, 0);
  if (!Number.isSafeInteger(recorded) || !Number.isSafeInteger(componentTotal) || (closeMatched && recorded !== componentTotal && blockers.length === 0)) blockers.push({ entryId: "day", reason: "Allocations do not equal the exact recorded activity." });
  const ready = Boolean(closeMatched && day.openRows.length && blockers.length === 0 && recorded === componentTotal && journal.unmapped.length === 0 && journal.balanced && journal.debitCents === recorded && journal.creditCents === recorded);
  const token = hash({ version: 1, date, sources: [...sources.entries()].sort(([a], [b]) => a.localeCompare(b)), replaySources, openingByEntry, components, revisions: revisions.map(r => r.id), frozen: frozen?.id ?? null, blockers });
  return { date, token, entryCount: day.openRows.length, attachedCount: day.attachedRows.length, closeReviewId: currentCloseId, closeMatched, closeStale: day.stale, openingByEntry, categories, journal, blockers, ready, mappingFrozenReason: frozenPostingReason(frozen?.throughDate, date) };
}

export async function getStandaloneAccountingDraft(actor: AuthenticatedUser | null, requestedDate?: string) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), date = parseCloseDate(requestedDate ?? chicagoToday());
  return prisma.$transaction(db => loadStandaloneDraft(db, access.organizationId, date), { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

export async function saveStandaloneAccountingMapping(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), org = access.organizationId, date = parseCloseDate(input.date);
  const key = typeof input.key === "string" ? input.key : "";
  if (!key || key.length > 200 || typeof input.token !== "string" || !/^[a-f0-9]{64}$/.test(input.token) || !(input.expectedMappingId === null || typeof input.expectedMappingId === "string")) throw new CollectionsError("Reload the standalone accounting worksheet.", 409);
  const evidence = typeof input.evidence === "string" ? input.evidence.trim() : "";
  if (input.confirmAccountant !== true || evidence.length < 5 || evidence.length > 1000) throw new CollectionsError("Record the accountant and approval reference and confirm the exact treatment (5-1,000 characters).");
  let accounts: ReturnType<typeof validateGlAccounts>;
  try { accounts = validateGlAccounts(input.debit, input.credit); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid GL accounts."); }
  return prisma.$transaction(async db => {
    await lockShadowPostingWrites(db, org);
    const data = await loadStandaloneDraft(db, org, date), category = data.categories.find(c => c.key === key), latest = category?.latest;
    if (!category || !data.closeMatched) throw new CollectionsError("This category no longer has a matched daily review.", 409);
    if (latest?.userId === access.actor.id && latest.requestToken === input.token && latest.previousMappingId === input.expectedMappingId && latest.effectiveFrom === date && latest.debit === accounts.debit && latest.credit === accounts.credit && latest.evidence === evidence) return { ok: true, duplicate: true, message: "That standalone mapping approval is already recorded.", mappingId: latest.id };
    if (data.token !== input.token || (latest?.id ?? null) !== input.expectedMappingId) throw new CollectionsError("Review, signed history or mapping changed. Reload and review before approving.", 409);
    await assertShadowPostingOpen(db, org, date);
    if (latest && latest.effectiveFrom > date) throw new CollectionsError("A later mapping exists. Earlier drafts cannot be silently recoded.", 409);
    const payload: MappingPayload = { version: 1, key, ...accounts, effectiveFrom: date, evidence, previousMappingId: latest?.id ?? null, requestToken: input.token };
    const occurredAt = new Date(Math.max(Date.now(), latest ? Date.parse(latest.recordedAt) + 1 : 0));
    const event = await db.collectionAccountEvent.create({ data: { organizationId: org, accountId: null, type: MAPPING, userId: access.actor.id, reason: key, occurredAt, before: { mappingId: latest?.id ?? null }, after: payload } });
    return { ok: true, duplicate: false, message: "Standalone accountant mapping recorded. Nothing was posted.", mappingId: event.id };
  }, { timeout: 30_000 });
}

export async function exportStandaloneAccountingDraft(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), org = access.organizationId, date = parseCloseDate(input.date);
  if (typeof input.token !== "string" || !/^[a-f0-9]{64}$/.test(input.token) || input.confirmShadow !== true) throw new CollectionsError("Review the current draft and acknowledge that it is not for posting or combining.");
  return prisma.$transaction(async db => {
    await lockShadowPostingWrites(db, org);
    const data = await loadStandaloneDraft(db, org, date);
    if (data.token !== input.token) throw new CollectionsError("Standalone evidence or mappings changed. Refresh before exporting.", 409);
    if (!data.ready || !data.closeReviewId) throw new CollectionsError("Resolve every blocker and map all entries using a current matched standalone daily review.", 409);
    const csv = standaloneJournalCsv(date, data.token, data.closeReviewId, data.journal.lines, new Map(Object.entries(data.openingByEntry)));
    const prior = await db.collectionAccountEvent.findFirst({ where: { organizationId: org, accountId: null, type: EXPORT, reason: date, userId: access.actor.id, after: { path: ["token"], equals: data.token } }, select: { id: true } });
    if (!prior) await recordAccountEvent(db, { organizationId: org, type: EXPORT, userId: access.actor.id, reason: date, after: { token: data.token, reviewId: data.closeReviewId, mappingIds: [...new Set(data.journal.lines.map(l => l.mappingId))], lineCount: data.journal.lines.length, debitCents: data.journal.debitCents, creditCents: data.journal.creditCents, csvSha256: createHash("sha256").update(csv).digest("hex"), internalOnly: true, standaloneOnly: true } });
    return csv;
  }, { timeout: 30_000 });
}
