import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { MAX_IMPORT_BYTES, readTable } from "../import/parse";
import { matchSupplemental, parseSupplemental, supplementalSummary, SUPPLEMENTAL_PROFILE, SUPPLEMENTAL_TABLE_PROFILE, type SupplementalRow } from "../import/supplemental";
import { resolveActiveAccountsDate } from "../import/report-date";
import { collectionsAccess } from "./access";

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const scope = (organizationId: string) => ({ organizationId, profileKey: SUPPLEMENTAL_PROFILE });
const lock = (tx: Prisma.TransactionClient, org: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"collections-automation:" + org}))`;
const accounts = (tx: Prisma.TransactionClient, org: string) => tx.collectionAccount.findMany({
  where: { organizationId: org }, select: { id: true, dealNumber: true, contractDate: true, stockNumberRaw: true, buyerNameRaw: true, vin: true, vehicle: { select: { vin: true } }, archivedAt: true, closedStatus: true, missingFromImportAt: true }
});
const opts = { timeout: 120_000, maxWait: 10_000 };
const approvalType = "SUPPLEMENTAL_MATCH_APPROVED";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type StoredRun = { id: string; status: string; previewRows: Prisma.JsonValue | null; totalRows: number };

/** Approval is of the source match only, never of the contract, balance or contact fields. */
async function matchReview(tx: Prisma.TransactionClient, org: string, run: StoredRun) {
  const rows = Array.isArray(run.previewRows) ? run.previewRows as unknown as SupplementalRow[] : [];
  const latest = await tx.collectionsImportRun.findFirst({ where: { ...scope(org), status: "COMMITTED" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true } });
  const current = run.status === "COMMITTED" && latest?.id === run.id && rows.length === run.totalRows;
  const eligible = new Map<number, { accountId: string; basis: string }>();
  if (current) {
    const live = await accounts(tx, org);
    const byId = new Map(live.map(a => [a.id, a]));
    for (const [index, match] of matchSupplemental(rows, live).entries()) {
      const original = rows[index];
      if (match.disposition === "MATCHED" && match.accountId && original.disposition === "MATCHED" && original.accountId === match.accountId) {
        eligible.set(match.rowNumber, { accountId: match.accountId, basis: digest([run.id, original, byId.get(match.accountId)]) });
      }
    }
  }
  const events = run.status === "COMMITTED" ? await tx.collectionAccountEvent.findMany({ where: { organizationId: org, type: approvalType, after: { path: ["importRunId"], equals: run.id } }, select: { accountId: true, after: true } }) : [];
  const approved = new Set<number>();
  const previouslyApproved = new Set<number>();
  for (const event of events) {
    const info = event.after as { rowNumber?: number; basis?: string } | null;
    if (typeof info?.rowNumber === "number") previouslyApproved.add(info.rowNumber);
    const row = typeof info?.rowNumber === "number" ? eligible.get(info.rowNumber) : undefined;
    if (row && row.accountId === event.accountId && row.basis === info?.basis) approved.add(info!.rowNumber!);
  }
  return { current, eligible, approved, previouslyApproved, fingerprint: digest([...eligible.entries()]) };
}

export async function approveSupplementalMatches(actor: AuthenticatedUser | null, id: string, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "IMPORT");
  const { rowNumbers, fingerprint, confirmed } = input;
  if (confirmed !== true || typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint) || !Array.isArray(rowNumbers) || rowNumbers.length < 1 || rowNumbers.length > 20_000 || rowNumbers.some(n => !Number.isSafeInteger(n) || n < 1) || new Set(rowNumbers).size !== rowNumbers.length) throw new CollectionsError("Select valid source rows and confirm the matching evidence.");
  return prisma.$transaction(async tx => {
    await lock(tx, access.organizationId);
    const run = await tx.collectionsImportRun.findFirst({ where: { ...scope(access.organizationId), id } });
    if (!run) throw new CollectionsError("Supplementary import not found.", 404);
    const review = await matchReview(tx, access.organizationId, run);
    if (!review.current || review.fingerprint !== fingerprint || rowNumbers.some(n => !review.eligible.has(n))) throw new CollectionsError("Source matches changed or are not eligible. Refresh the current report and review again.", 409);
    const pending = rowNumbers.filter(n => !review.approved.has(n));
    if (pending.length) await tx.collectionAccountEvent.createMany({ data: pending.map(rowNumber => {
      const row = review.eligible.get(rowNumber)!;
      return { organizationId: access.organizationId, accountId: row.accountId, userId: access.actor.id, type: approvalType, reason: "Manager approved corroborated supplementary account match only", after: json({ importRunId: id, rowNumber, basis: row.basis }) };
    }) });
    return { approved: pending.length, alreadyApproved: rowNumbers.length - pending.length };
  }, { ...opts, isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
async function assertNew(tx: Prisma.TransactionClient, org: string, fileHash: string, date: Date) {
  const prior = await tx.collectionsImportRun.findFirst({ where: { ...scope(org), status: "COMMITTED", OR: [{ fileHash }, { asOfDate: { gt: date } }] }, select: { fileHash: true } });
  if (prior) throw new CollectionsError(prior.fileHash === fileHash ? "This supplementary report was already saved." : "A newer supplementary report is already saved.", 409);
}
export async function previewSupplementalImport(actor: AuthenticatedUser | null, input: { fileName: string; bytes: Uint8Array; asOfDate?: string | null }) {
  const access = await collectionsAccess(actor, "IMPORT");
  if (!input.bytes.length || input.bytes.length > MAX_IMPORT_BYTES) throw new CollectionsError("Choose a nonempty CSV or Excel report up to 10 MB.");
  const fileName = input.fileName.trim().slice(0, 200);
  const date = resolveActiveAccountsDate(fileName, input.asOfDate, chicagoToday());
  if (!date.date) throw new CollectionsError(date.error ?? "Choose the actual report date.");
  const asOfDate = dateOnly(date.date);
  const fileHash = createHash("sha256").update(input.bytes).digest("hex");
  let rows: SupplementalRow[];
  try { rows = parseSupplemental(await readTable(input.bytes, fileName, SUPPLEMENTAL_TABLE_PROFILE), fileName.toLowerCase().endsWith(".csv")); }
  catch (e) { throw new CollectionsError(e instanceof Error && /^(Row |Select |Upload |Invalid )/.test(e.message) ? e.message : "The report could not be read. Export a new CSV or Excel file."); }
  return prisma.$transaction(async tx => {
    await lock(tx, access.organizationId);
    // Reopening an identical saved report is read-only and does not create a new
    // preview, cancel another pending upload, or append duplicate account evidence.
    const existing = await tx.collectionsImportRun.findFirst({
      where: { ...scope(access.organizationId), fileHash, status: "COMMITTED" },
      select: { id: true, asOfDate: true, summary: true }
    });
    if (existing) {
      if (toYmd(existing.asOfDate) !== toYmd(asOfDate)) throw new CollectionsError("This exact report was already saved with a different report date. Use its original date to reopen it.", 409);
      return { runId: existing.id, status: "COMMITTED" as const, summary: existing.summary };
    }
    await assertNew(tx, access.organizationId, fileHash, asOfDate);
    const matched = matchSupplemental(rows, await accounts(tx, access.organizationId));
    const summary = supplementalSummary(matched);
    await tx.collectionsImportRun.updateMany({ where: { ...scope(access.organizationId), status: "PREVIEW" }, data: { status: "CANCELLED", finishedAt: new Date(), previewRows: Prisma.DbNull } });
    const run = await tx.collectionsImportRun.create({ data: {
      ...scope(access.organizationId), fileName, fileHash, asOfDate, uploadedByUserId: access.actor.id,
      totalRows: matched.length, needsReviewCount: summary.review, previewRows: json(matched), summary: json(summary), status: "PREVIEW"
    }, select: { id: true } });
    return { runId: run.id, status: "PREVIEW" as const, summary };
  }, opts);
}

export async function listSupplementalImports(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "IMPORT");
  const runs = await prisma.collectionsImportRun.findMany({ where: scope(access.organizationId), orderBy: { createdAt: "desc" }, take: 30,
    select: { id: true, fileName: true, status: true, asOfDate: true, summary: true } });
  return runs.map(r => ({ ...r, asOfDate: toYmd(r.asOfDate) }));
}
export async function getSupplementalImport(actor: AuthenticatedUser | null, id: string, filter: string, page: number) {
  const access = await collectionsAccess(actor, "IMPORT");
  const run = await prisma.collectionsImportRun.findFirst({ where: { ...scope(access.organizationId), id } });
  if (!run) throw new CollectionsError("Supplementary import not found.", 404);
  const rows = Array.isArray(run.previewRows) ? run.previewRows as unknown as SupplementalRow[] : [];
  const review = await matchReview(prisma, access.organizationId, run);
  const ready = [...review.eligible.keys()].filter(n => !review.approved.has(n));
  const status = (r: SupplementalRow) => review.approved.has(r.rowNumber) ? "APPROVED" : review.eligible.has(r.rowNumber) ? "READY" : r.disposition === "MATCHED" ? "NOT_CURRENT" : r.disposition;
  const filtered = rows.filter(r => filter === "ALL" || r.disposition === filter || status(r) === filter);
  const pages = Math.max(1, Math.ceil(filtered.length / 50));
  const current = Math.max(1, Math.min(pages, Number.isFinite(page) ? Math.floor(page) : 1));
  return { id, fileName: run.fileName, status: run.status, asOfDate: toYmd(run.asOfDate), summary: run.summary, approval: { current: review.current, ready, approvedCount: review.approved.size, fingerprint: review.fingerprint }, page: current, pages, rows: filtered.slice((current - 1) * 50, current * 50).map(r => ({ rowNumber: r.rowNumber, accountId: r.accountId, disposition: r.disposition, approvalStatus: status(r), previouslyApproved: review.previouslyApproved.has(r.rowNumber), reason: r.reason, values: { "Deal Identifier": r.values["Deal Identifier"], "Signer First Name": r.values["Signer First Name"], "Signer Last Name": r.values["Signer Last Name"], "Vehicle Stock Number": r.values["Vehicle Stock Number"], "Account Status": r.values["Account Status"] } })) };
}
export async function getSupplementalSourceRow(actor: AuthenticatedUser | null, id: string, rowNumber: number) {
  const access = await collectionsAccess(actor, "IMPORT");
  const run = await prisma.collectionsImportRun.findFirst({ where: { ...scope(access.organizationId), id } });
  const rows = Array.isArray(run?.previewRows) ? run.previewRows as unknown as SupplementalRow[] : [];
  const row = rows.find(r => r.rowNumber === rowNumber);
  if (!row) throw new CollectionsError("Source row not found.", 404);
  const review = await matchReview(prisma, access.organizationId, run!);
  return { sourceRow: row, matchApproved: review.approved.has(rowNumber), previouslyApproved: review.previouslyApproved.has(rowNumber) };
}
export async function finishSupplementalImport(actor: AuthenticatedUser | null, id: string, action: "commit" | "cancel") {
  const access = await collectionsAccess(actor, "IMPORT");
  return prisma.$transaction(async tx => {
    await lock(tx, access.organizationId);
    const run = await tx.collectionsImportRun.findFirst({ where: { ...scope(access.organizationId), id } });
    if (!run || run.status !== "PREVIEW") throw new CollectionsError("Only an open supplementary preview may be changed.", 409);
    const now = new Date();
    if (action === "cancel") {
      await tx.collectionsImportRun.update({ where: { id }, data: { status: "CANCELLED", finishedAt: now, previewRows: Prisma.DbNull } });
      return { cancelled: true };
    }
    if (toYmd(run.asOfDate)! > chicagoToday()) throw new CollectionsError("The report date cannot be in the future.", 409);
    await assertNew(tx, access.organizationId, run.fileHash, run.asOfDate);
    if (!Array.isArray(run.previewRows) || run.previewRows.length !== run.totalRows || !run.totalRows) throw new CollectionsError("Preview incomplete. Upload the source report again.", 409);
    const before = run.previewRows as unknown as SupplementalRow[];
    const matched = matchSupplemental(before, await accounts(tx, access.organizationId));
    if (matched.some((r, i) => r.accountId !== before[i].accountId || r.disposition !== before[i].disposition)) throw new CollectionsError("Account matches changed since preview. Cancel this preview and upload again.", 409);
    const summary = supplementalSummary(matched);
    // Evidence only: no account fields, contact consents, customer/vehicle links, snapshots, or ledger mutations.
    await tx.collectionAccountEvent.createMany({ data: matched.flatMap(r => r.accountId ? [{
      organizationId: access.organizationId, accountId: r.accountId, type: "SUPPLEMENTAL_DETAILS_IMPORTED", userId: access.actor.id,
      reason: "Supplementary source details; verify before using contact or vehicle information",
      after: json({ importRunId: id, asOfDate: toYmd(run.asOfDate), homePhone: r.values["Signer Home Phone"], street: r.values["Signer Street"], vin: r.values["Vehicle VIN"], vehicle: [r.values["Vehicle Year"], r.values["Vehicle Make"], r.values["Vehicle Model"]].filter(Boolean).join(" ") })
    }] : []) });
    // Preserve the complete report (including non-active and unmatched rows) in the restricted supplementary run.
    await tx.collectionsImportRun.update({ where: { id }, data: { status: "COMMITTED", committedAt: now, committedByUserId: access.actor.id, finishedAt: now, summary: json(summary), previewRows: json(matched) } });
    return summary;
  }, opts);
}
