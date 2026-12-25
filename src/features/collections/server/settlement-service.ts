import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { addDays, chicagoToday, dateOnly, parseBusinessDate, toYmd } from "../domain/money-dates";
import { hasRecordedLedgerProvenance, inferredLedgerEntry } from "../domain/ledger-provenance";
import { assertAvailableBatch, currentSettlementBatches, entryClaims, isSettlementReturn, prepareSettlement, readSettlement, settlementEntryKey, settlementReferenceKey, settlementStale, SETTLEMENT_SOURCES, SETTLEMENT_TYPES, validateSettlementRange, type SavedSettlement, type SettlementBatch, type SettlementEntry, type SettlementSource, type SettlementType } from "../domain/settlement";
import { collectionsAccess } from "./access";
import { collidingNativeReferenceIds, loadNativeReferences, loadSourceEvidence, provenanceTransaction } from "./source-evidence";
import { loadStandaloneClose } from "./standalone-close-service";
import { settlementCoverage, summarizeRecordedAllocations } from "../domain/settlement-coverage";

type Db = Prisma.TransactionClient;
const EVENT = "SETTLEMENT_BATCH_REVIEW";
const MAX_ENTRIES = 1500, MAX_EVENTS = 2000;
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const knownSource = (value: string) => SETTLEMENT_SOURCES.includes(value as SettlementSource) ? value as SettlementSource : null;
const aliases = (...values: (string | null | undefined)[]) => [...new Set(values.filter((v): v is string => Boolean(v?.trim())).map(settlementReferenceKey))].sort();
const asError = (error: unknown) => new CollectionsError(error instanceof Error ? error.message : "Settlement evidence could not be reviewed.", 409);

async function historyFor(db: Db, org: string) {
  const events = await db.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: null, type: EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: MAX_EVENTS + 1, select: { id: true, reason: true, userId: true, occurredAt: true, after: true } });
  if (events.length > MAX_EVENTS) throw new CollectionsError("Settlement audit exceeds the supported review capacity. Arrange an indexed audit migration; no partial review was returned.", 409);
  try {
    const history = events.map(e => {
      const payload = readSettlement(e.after);
      if (payload.key !== e.reason) throw new Error("Settlement evidence identity is inconsistent.");
      return { ...payload, id: e.id, userId: e.userId, recordedAt: e.occurredAt.toISOString() };
    });
    return { history, current: currentSettlementBatches(history) };
  } catch (error) { throw asError(error); }
}

async function loadLedgerCandidates(db: Db, org: string, from: string, to: string) {
  const accountScope = { organizationId: org, contract: { organizationId: org, account: { organizationId: org } } };
  const records = await db.ledgerTransaction.findMany({ where: { ...accountScope, effectiveDate: { gte: dateOnly(from), lte: dateOnly(to) }, type: { in: [...SETTLEMENT_TYPES] }, source: { in: [...SETTLEMENT_SOURCES, "IMPORT"] } }, orderBy: [{ effectiveDate: "asc" }, { id: "asc" }], take: MAX_ENTRIES + 1,
    include: { contract: { select: { account: { select: { id: true, externalAccountId: true } } } } } });
  if (records.length > MAX_ENTRIES) throw new CollectionsError("Too many ledger entries for this review. Choose a shorter period; no partial list was returned.", 409);
  const originalsIds = [...new Set(records.flatMap(r => r.reversesTransactionId ? [r.reversesTransactionId] : []))];
  const originals = originalsIds.length ? await db.ledgerTransaction.findMany({ where: { ...accountScope, id: { in: originalsIds } }, include: { contract: { select: { account: { select: { id: true, externalAccountId: true } } } } } }) : [];
  const reversals = originalsIds.length ? await db.ledgerTransaction.groupBy({ by: ["reversesTransactionId"], where: { organizationId: org, reversesTransactionId: { in: originalsIds } }, _count: { _all: true } }) : [];
  const byId = new Map(originals.map(r => [r.id, r])), counts = new Map(reversals.map(r => [r.reversesTransactionId, r._count._all]));
  const { active } = await loadSourceEvidence(db, org, [...new Set([...records, ...originals].map(r => r.accountId))]);
  const collisions = collidingNativeReferenceIds(await loadNativeReferences(db, org));
  const evidenceFor = (row: (typeof records)[number]) => {
    const stored = active.get(row.id), provenance = provenanceTransaction(row);
    if (inferredLedgerEntry(provenance)) return null;
    const native = hasRecordedLedgerProvenance(row, row.contractId) && !collisions.has(row.id) && Boolean(row.referenceNumber?.trim());
    // A documented exact source record may fill a missing / ambiguous native reference; contract-only evidence cannot.
    const documented = stored?.sourceType === "PAYMENT_OR_SETTLEMENT_RECORD" || stored?.sourceType === "DEALERCENTER_TRANSACTION" ? stored : null;
    if (!native && !documented) return null;
    const ref = native ? row.referenceNumber! : documented!.entryReference!;
    return { ref, aliases: aliases(row.referenceNumber, documented?.entryReference), fingerprint: sha({ transaction: provenance, evidenceId: native ? null : documented?.id }) };
  };
  const entries: SettlementEntry[] = [], excluded: { id: string; date: string; reference: string; reason: string }[] = [];
  for (const row of records) {
    const date = toYmd(row.effectiveDate)!, type = row.type as SettlementType, ev = evidenceFor(row);
    let source = knownSource(row.source);
    const exclude = (reason: string) => excluded.push({ id: row.id, date, reference: row.referenceNumber ?? row.id, reason });
    if (row.accountId !== row.contract.account.id || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || !ev) { exclude("Exact, non-inferred and unambiguous source evidence is required."); continue; }
    let originalEvidence: string | null = null;
    if (isSettlementReturn(type)) {
      const original = row.reversesTransactionId && byId.get(row.reversesTransactionId), proof = original && evidenceFor(original);
      if (!original || !proof || !["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"].includes(original.type) || original.accountId !== row.accountId || original.contract.account.id !== row.accountId || original.contractId !== row.contractId || original.amountCents !== row.amountCents || original.effectiveDate > row.effectiveDate || counts.get(original.id) !== 1 || (knownSource(original.source) !== null && source !== null && original.source !== source) || ![...SETTLEMENT_SOURCES, "IMPORT"].includes(original.source)) { exclude("Return does not have one valid original payment of the same amount and compatible tender."); continue; }
      originalEvidence = proof.fingerprint;
      source ??= knownSource(original.source);
    } else if (row.reversesTransactionId) { exclude("Unexpected original transaction link."); continue; }
    entries.push({ key: settlementEntryKey("IMPORTED_LEDGER", row.id), origin: "IMPORTED_LEDGER", id: row.id, accountRef: row.contract.account.externalAccountId, reference: ev.ref, aliases: ev.aliases, effectiveDate: date, type, amountCents: row.amountCents, source,
      sourceFingerprint: sha({ entry: ev.fingerprint, originalEvidence, source, accountId: row.accountId }) });
  }
  return { entries, excluded };
}

async function loadCandidates(db: Db, org: string, from: string, to: string) {
  const result = await loadLedgerCandidates(db, org, from, to);
  const reviews = new Map<string, Awaited<ReturnType<typeof loadStandaloneClose>>>();
  const reviewedDay = async (date: string) => {
    const cached = reviews.get(date);
    if (cached) return cached;
    if (reviews.size >= 14) throw new CollectionsError("This batch requires more than 14 activity and original-payment days. Choose a shorter review period.", 409);
    const day = await loadStandaloneClose(db, org, date); reviews.set(date, day); return day;
  };
  for (let date = from; date <= to; date = addDays(date, 1)) {
    // Reuse exact open-only classification and return integrity checks. Attached history is never a candidate.
    const close = await reviewedDay(date);
    const reviewed = close.latest && !close.stale && close.latest.status === "MATCHED" && !close.issues.length;
    if (!reviewed && (close.openRows.length || close.issues.length)) result.excluded.push({ id: `standalone:${date}`, date, reference: "Standalone daily close", reason: "Complete a fresh, matched standalone tender review and resolve its integrity issues first." });
    if (!reviewed || !close.latest) continue;
    const byId = new Map(close.latest.classifications.map(c => [c.id, c.tender]));
    for (const row of close.openRows) {
      const source = knownSource(byId.get(row.id) ?? "");
      if (!source) continue;
      let originalEvidence: unknown = null;
      if (row.type === "RETURNED_PAYMENT") {
        const original = row.reversesTransactionId ? await db.collectionAccountEvent.findFirst({ where: { organizationId: org, accountId: null, id: row.reversesTransactionId, type: "STANDALONE_LEDGER_ENTRY" }, select: { after: true } }) : null;
        const originalDate = (original?.after as { effectiveDate?: string } | null)?.effectiveDate;
        const originalClose = originalDate && parseBusinessDate(originalDate) === originalDate && originalDate <= date ? await reviewedDay(originalDate) : null;
        const target = originalClose?.openRows.find(r => r.id === row.reversesTransactionId && r.openingId === row.openingId && r.type === "PAYMENT" && r.amountCents === row.amountCents);
        const originalReview = originalClose?.latest;
        if (!target || !originalReview || !originalClose || originalClose.stale || originalClose.issues.length || originalReview.status !== "MATCHED" || originalReview.classifications.find(c => c.id === target.id)?.tender !== source) {
          result.excluded.push({ id: row.id, date, reference: row.reference, reason: "Return requires the original payment's current matched review with the same tender. Resolve the original review first." });
          continue;
        }
        originalEvidence = { target, reviewId: originalReview.id, fingerprint: originalClose.fingerprint };
      }
      result.entries.push({ key: settlementEntryKey("STANDALONE", row.id), origin: "STANDALONE", id: row.id, accountRef: row.opening!.reference, reference: row.reference, aliases: aliases(row.reference), effectiveDate: row.effectiveDate, type: row.type, amountCents: row.amountCents, source,
        sourceFingerprint: sha({ row, source, reviewId: close.latest.id, fingerprint: close.fingerprint, originalEvidence }) });
    }
  }
  if (result.entries.length > MAX_ENTRIES) throw new CollectionsError("Too many eligible entries for this review. Choose a shorter period; no partial list was returned.", 409);
  result.entries.sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.key.localeCompare(b.key));
  return result;
}

async function loadRegister(db: Db, org: string, from: string, to: string) {
  const { history, current } = await historyFor(db, org), { entries, excluded } = await loadCandidates(db, org, from, to);
  const claims = new Map<string, SavedSettlement>();
  for (const batch of current.filter(r => r.state === "ACTIVE")) for (const entry of batch.entries) for (const key of entryClaims(entry)) claims.set(key, batch);
  const candidates = entries.map(entry => {
    const owner = entryClaims(entry).map(key => claims.get(key)).find(Boolean);
    return { ...entry, claimedBy: owner ? { key: owner.key, from: owner.from, to: owner.to, reference: owner.batchReference } : null };
  });
  // Show only batches whose original range equals this review period; claims remain organization-wide.
  const batches = current.filter(r => r.from === from && r.to === to).map(batch => ({ ...batch, stale: settlementStale(batch, entries) }));
  const batchKeys = new Set(batches.map(b => b.key));
  const token = sha({ from, to, entries, excluded, tipIds: current.map(r => r.id).sort() });
  const periodHistory = history.filter(e => batchKeys.has(e.key));
  return { from, to, candidates, excluded, batches, token, entries, history: periodHistory.slice(0, 50), historyCount: periodHistory.length };
}

function range(from: unknown, to: unknown) {
  try { return validateSettlementRange(from, to, chicagoToday()); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid settlement period."); }
}

export async function getSettlementRegister(actor: AuthenticatedUser | null, from = chicagoToday(), to = from) {
  const { organizationId } = await collectionsAccess(actor, "APPROVE_MONEY");
  range(from, to);
  return prisma.$transaction(async db => {
    const data = await loadRegister(db, organizationId, from, to);
    const coverage = settlementCoverage(data.entries, data.batches);
    const importedEntryIds = coverage.entries.filter(e => e.origin === "IMPORTED_LEDGER" && !isSettlementReturn(e.type)).map(e => e.id);
    const splits = importedEntryIds.length ? await db.ledgerAllocation.findMany({ where: { transactionId: { in: importedEntryIds }, transaction: { organizationId, contract: { organizationId, account: { organizationId } } } }, select: { transactionId: true, bucket: true, installmentNumber: true, amountCents: true } }) : [];
    const byTransaction = new Map<string, typeof splits>();
    for (const row of splits) { const list = byTransaction.get(row.transactionId) ?? []; list.push(row); byTransaction.set(row.transactionId, list); }
    const allocationSummary = summarizeRecordedAllocations(coverage.entries, byTransaction);
    return { from, to, candidates: data.candidates, excluded: data.excluded, batches: data.batches, token: data.token, history: data.history, historyCount: data.historyCount,
      coverage: { groups: coverage.groups, matchedBatches: coverage.matchedBatches, matchedBankNet: coverage.matchedBankNet }, allocationSummary };
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}

export async function saveSettlementBatch(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), org = access.organizationId, { from, to } = range(input.from, input.to);
  if (!["REVIEW", "VOID"].includes(String(input.action)) || typeof input.requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId)) throw new CollectionsError("Reload the worksheet before recording this review.");
  const requestId = input.requestId, requestFingerprint = sha(input);
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${org}`}))`;
    const { history, current } = await historyFor(db, org), replay = history.find(e => e.requestId === requestId);
    if (replay) {
      if (replay.userId !== access.actor.id || replay.requestFingerprint !== requestFingerprint) throw new CollectionsError("That request identity already recorded different evidence. Reload before retrying.", 409);
      return { ok: true, message: "This exact review was already recorded.", id: replay.id };
    }
    let payload: SettlementBatch;
    if (input.action === "VOID") {
      const prior = current.find(e => e.key === input.key), note = text(input.note);
      if (!prior || prior.state !== "ACTIVE" || prior.from !== from || prior.to !== to || prior.id !== input.expectedId || input.confirmEvidence !== true || note.length < 5 || note.length > 1000) throw new CollectionsError("Select the current active batch and explain why its evidence is being voided.", 409);
      // Allow voiding even if source review is broken/stale; preserve its complete prior snapshot.
      payload = { ...readSettlement(prior), previousId: prior.id, state: "VOIDED", note, requestId, requestFingerprint };
    } else {
      const reg = await loadRegister(db, org, from, to);
      if (reg.token !== input.token) throw new CollectionsError("Recorded entries or batch reviews have changed. Reload and compare the current evidence.", 409);
      try { payload = prepareSettlement(input, reg.entries, chicagoToday(), requestFingerprint); } catch (error) { throw asError(error); }
      const prior = current.find(e => e.key === payload.key);
      if (payload.previousId !== (prior?.id ?? null)) throw new CollectionsError("Another manager changed this batch or this batch reference already exists. Review the current record first.", 409);
      if (prior && (prior.from !== from || prior.to !== to)) throw new CollectionsError("The existing batch uses a different effective period. Review it in its original period; use a new source reference only for a distinct batch.", 409);
      if (prior && payload.note.length < 5) throw new CollectionsError("Explain why this batch evidence is changing or being restored.");
      try { assertAvailableBatch(payload, current); readSettlement(payload); } catch (error) { throw asError(error); }
    }
    const at = Math.max(Date.now(), ...history.slice(0, 1).map(e => Date.parse(e.recordedAt) + 1));
    const event = await db.collectionAccountEvent.create({ data: { organizationId: org, accountId: null, type: EVENT, reason: payload.key, userId: access.actor.id, occurredAt: new Date(at), after: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue } });
    return { ok: true, id: event.id, message: payload.state === "VOIDED" ? "Review voided; original evidence is retained. Claims are released for a corrected review. No funds changed." : payload.comparison.status === "MATCHED" ? "Recorded entries and observed bank movement match within this batch; no funds or balances changed." : "Review saved with unresolved differences. Follow-up is required; no funds or balances changed." };
  }, { timeout: 30_000 });
}
