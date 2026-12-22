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
  const filtered = rows.filter(r => filter === "ALL" || r.disposition === filter);
  const pages = Math.max(1, Math.ceil(filtered.length / 50));
  const current = Math.max(1, Math.min(pages, Number.isFinite(page) ? Math.floor(page) : 1));
  return { id, fileName: run.fileName, status: run.status, asOfDate: toYmd(run.asOfDate), summary: run.summary, page: current, pages, rows: filtered.slice((current - 1) * 50, current * 50).map(r => ({ rowNumber: r.rowNumber, accountId: r.accountId, disposition: r.disposition, reason: r.reason, values: { "Deal Identifier": r.values["Deal Identifier"], "Signer First Name": r.values["Signer First Name"], "Signer Last Name": r.values["Signer Last Name"], "Vehicle Stock Number": r.values["Vehicle Stock Number"], "Account Status": r.values["Account Status"] } })) };
}
export async function getSupplementalSourceRow(actor: AuthenticatedUser | null, id: string, rowNumber: number) {
  const access = await collectionsAccess(actor, "IMPORT");
  const run = await prisma.collectionsImportRun.findFirst({ where: { ...scope(access.organizationId), id } });
  const rows = Array.isArray(run?.previewRows) ? run.previewRows as unknown as SupplementalRow[] : [];
  const row = rows.find(r => r.rowNumber === rowNumber);
  if (!row) throw new CollectionsError("Source row not found.", 404);
  return { sourceRow: row };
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
