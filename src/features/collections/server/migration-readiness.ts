import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { compareMigrationFile, MIGRATION_KINDS, type MigrationAccount, type MigrationComparison, type MigrationKind } from "../domain/migration-readiness";
import { chicagoToday, dateOnly, parseBusinessDate, toYmd } from "../domain/money-dates";
import { HISTORY_PROFILES, withColumnMap } from "../import/history-profiles";
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, normalizeHeader, parseTable, readTable } from "../import/parse";
import type { ImportProfile } from "../import/profiles";
import { collectionsAccess } from "./access";
import { lockShadowPostingWrites } from "./period-control";

type Db = Prisma.TransactionClient;
const EVENT = "MIGRATION_SOURCE_FILE_REVIEW";
const MAX_ACCOUNTS = 10_000;
const MAX_LEDGER = 100_000;
const VERSION = 1;
const NOTES_PROFILE: ImportProfile = {
  key: "DEALERCENTER_HISTORY_NOTES",
  label: "DealerCenter note inventory (account, date, reference)",
  matchFields: ["externalAccountId"], allowRepeatedMatch: true,
  fields: [
    { field: "externalAccountId", columns: ["AccountId", "Account Id", "Account Number", "AcctId", "Account"], kind: "text", required: true },
    { field: "date", columns: ["NoteDate", "Note Date", "CreatedDate", "Date"], kind: "date", required: true },
    { field: "reference", columns: ["NoteId", "Note ID", "Reference", "Note Reference"], kind: "text", required: true }
  ]
};
const sha = (input: string | Uint8Array) => createHash("sha256").update(input).digest("hex");
const hash = (value: unknown) => sha(JSON.stringify(value));
const isDigest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export type MigrationReviewStatus = "MISSING" | "WITHDRAWN" | "STALE" | "CURRENT_MATCHED" | "CURRENT_EXCEPTIONS" | "CURRENT_INVENTORY";
type FileSummary = { version: 1; kind: MigrationKind; fileName: string; sourceHash: string; sourceLocator: string; through: string; declaredRows: number; columns: Record<string, string>; dataFingerprint: string; qualified: boolean; matched: number; inventoried: number; exceptions: number; activeExceptions: number; accounts: MigrationComparison["accounts"]; sourceChecks: MigrationComparison["sourceChecks"] };
type Review = { version: 1; kind: MigrationKind; state: "REVIEWED" | "WITHDRAWN"; previousId: string | null; requestToken: string; reviewerId: string; reviewer: string; reason: string; summary: FileSummary | null };
type Tip = { id: string; occurredAt: Date; after: unknown };

function kindOf(value: unknown): MigrationKind {
  if (!MIGRATION_KINDS.includes(value as MigrationKind)) throw new CollectionsError("Choose contracts, payment history or note inventory.");
  return value as MigrationKind;
}
function required(value: unknown, name: string, min: number, max: number) {
  const str = typeof value === "string" ? value.trim() : "";
  if (str.length < min || str.length > max) throw new CollectionsError(`Enter ${name} (${min}-${max} characters).`);
  return str;
}
function dateOf(value: unknown) {
  const d = parseBusinessDate(value);
  if (!d || d > chicagoToday()) throw new CollectionsError("Choose a report cutoff on or before today.");
  return d;
}
function reviewOf(raw: unknown, kind: MigrationKind): Review {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new CollectionsError("Stored migration review is invalid. Ask an administrator to inspect its audit trail.", 409);
  const r = raw as Review, s = r.summary;
  if (r.version !== VERSION || r.kind !== kind || (r.state !== "REVIEWED" && r.state !== "WITHDRAWN") || !isDigest(r.requestToken) || !(r.previousId === null || typeof r.previousId === "string") || typeof r.reviewerId !== "string" || typeof r.reviewer !== "string" || typeof r.reason !== "string" || (r.state === "REVIEWED" && (!s || s.version !== VERSION || s.kind !== kind || !isDigest(s.sourceHash) || !isDigest(s.dataFingerprint) || typeof s.qualified !== "boolean" || typeof s.through !== "string" || parseBusinessDate(s.through) !== s.through || !Number.isSafeInteger(s.declaredRows) || !Number.isSafeInteger(s.activeExceptions) || !Array.isArray(s.accounts) || !Array.isArray(s.sourceChecks)))) throw new CollectionsError("Stored migration review is invalid. Ask an administrator to inspect its audit trail.", 409);
  if (r.state === "WITHDRAWN" && s !== null) throw new CollectionsError("Stored migration withdrawal is invalid.", 409);
  return r;
}
async function latest(db: Db, org: string, kind: MigrationKind): Promise<Tip | null> {
  return db.collectionAccountEvent.findFirst({ where: { organizationId: org, accountId: null, type: EVENT, reason: kind }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], select: { id: true, occurredAt: true, after: true } });
}

/** Full company evidence with explicit fail-closed capacity limits. No partial totals. */
async function snapshot(db: Db, org: string, through: string, kind: MigrationKind) {
  const accounts = await db.collectionAccount.findMany({
    where: { organizationId: org }, take: MAX_ACCOUNTS + 1, orderBy: { id: "asc" },
    select: { id: true, externalAccountId: true, archivedAt: true, closedStatus: true, missingFromImportAt: true, servicingContract: {
      select: { id: true, organizationId: true, contractDate: true, firstDueDate: true, frequency: true, calcMethod: true, paymentAmountCents: true, numberOfPayments: true, totalOfPaymentsCents: true, amountFinancedCents: true, aprBasisPoints: true, sideNoteCents: true, cashPriceCents: true, downPaymentCents: true,
        schedules: { where: { OR: [{ version: 1 }, { isCurrent: true }] }, orderBy: { id: "asc" }, select: { id: true, organizationId: true, version: true, isCurrent: true, installments: { orderBy: { number: "asc" }, select: { number: true, dueDate: true, amountCents: true, principalCents: true, interestCents: true } } } }
      }
    } }
  });
  if (accounts.length > MAX_ACCOUNTS) throw new CollectionsError(`Migration review exceeds the ${MAX_ACCOUNTS} account limit. No partial evidence was produced.`, 409);
  const entries = kind === "PAYMENTS" ? await db.ledgerTransaction.findMany({
    where: { organizationId: org, effectiveDate: { lte: dateOnly(through) } }, take: MAX_LEDGER + 1, orderBy: { id: "asc" },
    select: { id: true, accountId: true, contractId: true, type: true, amountCents: true, effectiveDate: true, referenceNumber: true, idempotencyKey: true, reversesTransactionId: true, contract: { select: { organizationId: true, accountId: true } } }
  }) : [];
  if (entries.length > MAX_LEDGER) throw new CollectionsError(`Migration review exceeds the ${MAX_LEDGER} ledger entry limit. No partial evidence was produced.`, 409);
  const accountMap = new Map(accounts.map(a => [a.id, a]));
  if (accounts.some(a => a.servicingContract && (a.servicingContract.organizationId !== org || a.servicingContract.schedules.some(s => s.organizationId !== org))) || entries.some(t => !accountMap.has(t.accountId) || accountMap.get(t.accountId)?.servicingContract?.id !== t.contractId || t.contract.organizationId !== org || t.contract.accountId !== t.accountId)) throw new CollectionsError("The company has inconsistent account / ledger links. Resolve those records before reviewing migration evidence.", 409);
  const result: MigrationAccount[] = accounts.map(a => {
    const c = a.servicingContract, originalSchedules = c?.schedules.filter(s => s.version === 1).map(s => ({ id: s.id, installments: s.installments.length, cents: s.installments.reduce((sum, i) => sum + i.amountCents, 0) })) ?? [];
    return { id: a.id, externalId: a.externalAccountId, active: !a.archivedAt && !a.closedStatus, missingFromImport: Boolean(a.missingFromImportAt), entries: [], contract: c ? { id: c.id, date: toYmd(c.contractDate)!, firstDueDate: toYmd(c.firstDueDate)!, frequency: c.frequency, calcMethod: c.calcMethod, paymentAmount: c.paymentAmountCents, numberOfPayments: c.numberOfPayments, totalOfPayments: c.totalOfPaymentsCents, amountFinanced: c.amountFinancedCents, apr: c.aprBasisPoints, sideNote: c.sideNoteCents, cashPrice: c.cashPriceCents, downPayment: c.downPaymentCents, originalSchedules, currentSchedules: c.schedules.filter(s => s.isCurrent).map(s => ({ id: s.id, installments: s.installments.length })) } : null };
  });
  const byAccount = new Map(result.map(a => [a.id, a]));
  for (const t of entries) byAccount.get(t.accountId)!.entries.push({ id: t.id, accountId: t.accountId, contractId: t.contractId, reference: t.referenceNumber, type: t.type, date: toYmd(t.effectiveDate)!, amountCents: t.amountCents, key: t.idempotencyKey, reversalId: t.reversesTransactionId });
  // Include actual installment values even when the count/sum don't change; the preview is tied to the exact data.
  return { accounts: result, fingerprint: hash({ version: VERSION, kind, through, accounts, entries }) };
}

/** Use inside the caller's consistent transaction when constructing a release packet. */
export async function getMigrationReviewStatuses(db: Db, organizationId: string) {
  const result = [];
  for (const kind of MIGRATION_KINDS) {
    const tip = await latest(db, organizationId, kind), review = tip ? reviewOf(tip.after, kind) : null;
    const summary = review?.summary ?? null;
    let status: MigrationReviewStatus = !review ? "MISSING" : review.state === "WITHDRAWN" ? "WITHDRAWN" : "STALE";
    if (review?.state === "REVIEWED" && summary && (await snapshot(db, organizationId, summary.through, kind)).fingerprint === summary.dataFingerprint) status = summary.qualified ? "CURRENT_MATCHED" : kind === "NOTES" && !summary.exceptions && !summary.activeExceptions ? "CURRENT_INVENTORY" : "CURRENT_EXCEPTIONS";
    result.push({ kind, status, reviewId: tip?.id ?? null, summary, through: summary?.through ?? null, sourceHash: summary?.sourceHash ?? null, activeExceptions: summary?.activeExceptions ?? null, recordedAt: tip?.occurredAt.toISOString() ?? null, reviewer: review?.reviewer ?? null, reason: review?.reason ?? null });
  }
  return result;
}

export async function getMigrationReadiness(actor: AuthenticatedUser | null) {
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db);
    const reviews = await getMigrationReviewStatuses(db, access.organizationId);
    return { reviews, today: chicagoToday() };
  }, { isolationLevel: "RepeatableRead", timeout: 120_000 });
}

type FileInput = { kind: unknown; through: unknown; sourceLocator: unknown; declaredRows: unknown; fileName: string; bytes: Uint8Array; columnMap?: unknown };
async function parseFile(input: FileInput) {
  const kind = kindOf(input.kind), through = dateOf(input.through), sourceLocator = required(input.sourceLocator, "a secure source archive/report reference", 5, 180);
  const rowInput = String(input.declaredRows ?? "");
  if (!/^\d+$/.test(rowInput) || !Number.isSafeInteger(Number(rowInput)) || Number(rowInput) < 0 || Number(rowInput) > MAX_IMPORT_ROWS) throw new CollectionsError(`Enter the original report's exact row count (0-${MAX_IMPORT_ROWS}).`);
  const declaredRows = Number(rowInput);
  const fileName = required(input.fileName, "a source file name", 1, 200);
  if (!input.bytes.length || input.bytes.length > MAX_IMPORT_BYTES) throw new CollectionsError("Choose a source file up to 10 MB.", 413);
  const base = kind === "NOTES" ? NOTES_PROFILE : HISTORY_PROFILES[kind];
  const map = input.columnMap ?? {};
  if (!map || typeof map !== "object" || Array.isArray(map)) throw new CollectionsError("Column mapping must be a JSON object.");
  const columnMap: Record<string, string> = {};
  for (const [field, value] of Object.entries(map)) {
    if (!base.fields.some(f => f.field === field) || typeof value !== "string" || !value.trim() || value.length > 150) throw new CollectionsError("Choose valid column mapping field names and headers.");
    columnMap[field] = value.trim();
  }
  const profile = withColumnMap(base, columnMap);
  const table = await readTable(input.bytes, fileName, profile).catch(() => { throw new CollectionsError("The source file could not be read. Choose a DealerCenter CSV or XLSX export."); });
  // No ambiguous header alias or duplicate mapping. The standard parser would otherwise select the first one.
  const normalize = normalizeHeader;
  const headers = table.headers.map(normalize), claimed = new Set<number>(), columns: Record<string, string> = {};
  for (const f of profile.fields) {
    const chosen = columnMap[f.field];
    const matches = headers.flatMap((h, i) => (chosen ? normalize(chosen) === h : f.columns.map(normalize).includes(h)) ? [i] : []);
    if (matches.length > 1 || (chosen && matches.length !== 1) || (matches.length && claimed.has(matches[0]))) throw new CollectionsError(`Ambiguous or missing source header for ${f.field}. Choose one exact column mapping and preview again.`);
    if (matches.length) { claimed.add(matches[0]); columns[f.field] = table.headers[matches[0]]; }
  }
  const parsed = parseTable(table, profile);
  if (table.rows.length !== declaredRows || parsed.rows.length !== declaredRows || parsed.errors.length || parsed.missingColumns.length) {
    const detail = parsed.errors[0]?.message ?? `Source contains ${table.rows.length} nonempty rows; ${parsed.rows.length} valid rows.`;
    throw new CollectionsError(`No partial review recorded. Declared ${declaredRows} rows. ${detail}`, 409);
  }
  return { kind, through, sourceLocator, declaredRows, columns, fileName, sourceHash: sha(input.bytes), rows: parsed.rows };
}

async function compare(db: Db, org: string, source: Awaited<ReturnType<typeof parseFile>>) {
  const data = await snapshot(db, org, source.through, source.kind);
  const { rows, ...metadata } = source;
  const summary: FileSummary = { version: VERSION, ...metadata, dataFingerprint: data.fingerprint, ...compareMigrationFile(source.kind, rows, data.accounts, source.through) };
  return summary;
}

export async function previewMigrationReview(actor: AuthenticatedUser | null, input: FileInput) {
  await collectionsAccess(actor, "APPROVE_MONEY");
  const source = await parseFile(input);
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db);
    const tip = await latest(db, access.organizationId, source.kind);
    const summary = await compare(db, access.organizationId, source);
    const previousId = tip?.id ?? null;
    const token = hash({ summary, previousId });
    return { summary, previousId, token };
  }, { isolationLevel: "RepeatableRead", timeout: 120_000 });
}

export async function recordMigrationReview(actor: AuthenticatedUser | null, input: FileInput & { previousId: unknown; token: unknown; confirmed: unknown }) {
  await collectionsAccess(actor, "APPROVE_MONEY");
  if (!isDigest(input.token) || !(input.previousId === null || typeof input.previousId === "string") || input.confirmed !== true) throw new CollectionsError("Preview the exact file and confirm that you reviewed the source and exceptions.", 409);
  const source = await parseFile(input);
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db), org = access.organizationId;
    await lockShadowPostingWrites(db, org);
    const tip = await latest(db, org, source.kind), previous = tip ? reviewOf(tip.after, source.kind) : null;
    const summary = await compare(db, org, source);
    const token = hash({ summary, previousId: input.previousId });
    if (token !== input.token) throw new CollectionsError("The file, scope or ledger has changed. Preview it again.", 409);
    if (previous?.state === "REVIEWED" && previous.previousId === input.previousId && previous.requestToken === token && previous.reviewerId === access.actor.id) return { ok: true, message: "This exact migration review was already recorded.", reviewId: tip!.id };
    if ((tip?.id ?? null) !== input.previousId) throw new CollectionsError("Another migration review was saved. Preview again.", 409);
    const after: Review = { version: VERSION, kind: source.kind, state: "REVIEWED", previousId: tip?.id ?? null, requestToken: token, reviewerId: access.actor.id, reviewer: access.actor.name, reason: "", summary };
    const event = await db.collectionAccountEvent.create({ data: { organizationId: org, accountId: null, type: EVENT, reason: source.kind, userId: access.actor.id, occurredAt: new Date(Math.max(Date.now(), (tip?.occurredAt.getTime() ?? 0) + 1)), after: after as unknown as Prisma.InputJsonValue } });
    return { ok: true, message: "Source evidence recorded. No import, posting, reconciliation clearance or cutover occurred.", reviewId: event.id };
  }, { isolationLevel: "ReadCommitted", timeout: 120_000 });
}

export async function withdrawMigrationReview(actor: AuthenticatedUser | null, input: { kind: unknown; previousId: unknown; reason: unknown }) {
  const kind = kindOf(input.kind), reason = required(input.reason, "a withdrawal reason", 5, 1000);
  if (typeof input.previousId !== "string" || !input.previousId) throw new CollectionsError("Open the current review before withdrawing it.");
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db), org = access.organizationId;
    await lockShadowPostingWrites(db, org);
    const tip = await latest(db, org, kind), previous = tip ? reviewOf(tip.after, kind) : null;
    if (previous?.state === "WITHDRAWN" && previous.previousId === input.previousId && previous.reviewerId === access.actor.id && previous.reason === reason) return { ok: true, message: "This migration review was already withdrawn.", reviewId: tip!.id };
    if (!tip || !previous || previous.state !== "REVIEWED" || tip.id !== input.previousId) throw new CollectionsError("The review has changed. Refresh first.", 409);
    const after: Review = { version: VERSION, kind, state: "WITHDRAWN", previousId: tip.id, requestToken: hash({ kind, previousId: tip.id, reason }), reviewerId: access.actor.id, reviewer: access.actor.name, reason, summary: null };
    const event = await db.collectionAccountEvent.create({ data: { organizationId: org, accountId: null, type: EVENT, reason: kind, userId: access.actor.id, occurredAt: new Date(Math.max(Date.now(), tip.occurredAt.getTime() + 1)), after: after as unknown as Prisma.InputJsonValue } });
    return { ok: true, message: "Review withdrawn. The prior file evidence remains in audit history.", reviewId: event.id };
  }, { timeout: 30_000 });
}
