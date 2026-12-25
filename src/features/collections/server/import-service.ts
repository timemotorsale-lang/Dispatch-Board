/**
 * DealerCenter import: upload -> validate -> preview -> owner confirms -> commit (one transaction).
 * Never deletes accounts. Never overwrites the account type. Never links a customer by name.
 */
import { createHash, randomUUID } from "node:crypto";

import { Prisma } from "@prisma/client";

import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { normalizeStockNumber } from "@/server/vehicle-registry/domain";

import { CollectionsError } from "../config/permissions";
import { chicagoToday, dateFromFileName, dateOnly, toYmd } from "../domain/money-dates";
import { MAX_IMPORT_BYTES, normalizeHeader, parseTable, readTable, type ParseIssue } from "../import/parse";
import { COMPARED_FIELDS, buildPreview, hasLinkedIdentityConflict, nameKey, toImportRecord, type ExistingAccount, type ImportRecord, type PreviewRow, type PreviewSummary, type RowMatch } from "../import/preview";
import { resolveActiveAccountsDate } from "../import/report-date";
import { isSupplementalReport } from "../import/supplemental";
import { DEALERCENTER_ACTIVE_ACCOUNTS } from "../import/profiles";
import { collectionsAccess, recordAccountEvent } from "./access";
import { isStorageReady, storeRestrictedDocument } from "./documents";
import { loadWorkflowState, statusFor } from "./account-state";
import { loadCollectionsSettings } from "./settings-store";
import { listCollectionsImportRecovery } from "@/server/migration/import-receipts";

type Db = Prisma.TransactionClient;

export type StoredPreview = { rows: PreviewRow[]; missingAccountIds: string[]; validatedReportDate?: string; sourceBaseline?: string };

function storedPreviewIssue(stored: StoredPreview | null, run: { asOfDate: Date; fileName: string; totalRows: number }) {
  if (!Array.isArray(stored?.rows) || stored.rows.length === 0 || stored.rows.length !== run.totalRows || !Array.isArray(stored.missingAccountIds)) {
    return "The preview is incomplete. Upload the full Active Accounts report again.";
  }
  const ids = new Set(stored.rows.map(row => row?.externalAccountId));
  if (ids.size !== stored.rows.length || [...ids].some(id => typeof id !== "string" || !id.trim())) return "This preview has invalid or repeated AccountIds. Upload the corrected complete report again.";
  const asOf = toYmd(run.asOfDate);
  if ((stored.validatedReportDate ?? dateFromFileName(run.fileName)) !== asOf) return "This older preview does not have a verified report date. Select the actual data-as-of date and upload again.";
  if (typeof stored.sourceBaseline !== "string" || !/^[a-f0-9]{64}$/.test(stored.sourceBaseline)) return "This older preview has no verified change baseline. Upload the complete report again before confirming.";
  if (stored.rows.some(row => typeof row.identityConflict !== "boolean")) return "This older preview has no verified linked-account identity check. Upload the complete report again before confirming.";
  return null;
}

function json(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

/** Vehicle by normalized stock number; customer suggestion from the vehicle's current owner, else a unique name match. */
async function findMatches(db: Db, organizationId: string, records: ImportRecord[]) {
  const matches = new Map<string, RowMatch>();
  const stockKeys = new Map<string, string>();
  for (const record of records) {
    const normalized = record.stockNumber ? normalizeStockNumber(record.stockNumber).normalized : null;
    if (normalized) stockKeys.set(record.externalAccountId, normalized);
  }
  const vehicles = stockKeys.size
    ? await db.vehicle.findMany({
      where: { organizationId, status: "ACTIVE", mergedIntoVehicleId: null, stockNumberNormalized: { in: [...new Set(stockKeys.values())] } },
      select: { id: true, stockNumberNormalized: true, customerRelationships: { where: { effectiveTo: null, relationshipType: "OWNER" }, select: { customerId: true } } }
    })
    : [];
  const vehiclesByStock = new Map<string, typeof vehicles>();
  for (const vehicle of vehicles) if (vehicle.stockNumberNormalized) vehiclesByStock.set(vehicle.stockNumberNormalized, [...(vehiclesByStock.get(vehicle.stockNumberNormalized) ?? []), vehicle]);
  const customers = await db.customer.findMany({ where: { organizationId, mergedIntoCustomerId: null, archivedAt: null, status: "ACTIVE" }, select: { id: true, displayName: true } });
  const eligibleCustomerIds = new Set(customers.map(customer => customer.id));
  const byName = new Map<string, string[]>();
  for (const customer of customers) {
    const key = nameKey(customer.displayName);
    if (key) byName.set(key, [...(byName.get(key) ?? []), customer.id]);
  }
  for (const record of records) {
    const possibleVehicles = vehiclesByStock.get(stockKeys.get(record.externalAccountId) ?? "") ?? [];
    const vehicle = possibleVehicles.length === 1 ? possibleVehicles[0] : null;
    const owners = [...new Set(vehicle?.customerRelationships.map(relationship => relationship.customerId) ?? [])];
    const vehicleCustomer = owners.length === 1 && eligibleCustomerIds.has(owners[0]) ? owners[0] : null;
    const nameMatches = byName.get(nameKey(record.buyerName)) ?? [];
    matches.set(record.externalAccountId, {
      vehicleId: vehicle?.id ?? null,
      suggestedCustomerId: vehicleCustomer ?? (nameMatches.length === 1 ? nameMatches[0] : null),
      suggestionSource: vehicleCustomer ? "VEHICLE" : nameMatches.length === 1 ? "NAME" : null
    });
  }
  return matches;
}

/** Re-read candidate identity only after locking the canonical rows. The CRM
 * link workflow locks Customer then Vehicle in this order, and registry
 * identity/owner updates must acquire the same Vehicle row. Suggestions are
 * not confirmed customer identities. */
async function lockMatchEvidence(db: Db, organizationId: string, matches: Map<string, RowMatch>) {
  const candidates = [...matches.values()];
  const customers = [...new Set(candidates.flatMap(match => match.suggestedCustomerId ? [match.suggestedCustomerId] : []))].sort();
  const vehicles = [...new Set(candidates.flatMap(match => match.vehicleId ? [match.vehicleId] : []))].sort();
  if (customers.length) await db.$queryRaw`SELECT id FROM "Customer" WHERE "organizationId" = ${organizationId} AND id IN (${Prisma.join(customers)}) ORDER BY id FOR UPDATE`;
  if (vehicles.length) {
    await db.$queryRaw`SELECT id FROM "Vehicle" WHERE "organizationId" = ${organizationId} AND id IN (${Prisma.join(vehicles)}) ORDER BY id FOR UPDATE`;
    await db.$queryRaw`SELECT cv.id FROM "CustomerVehicle" cv JOIN "Vehicle" v ON v.id = cv."vehicleId" WHERE v."organizationId" = ${organizationId} AND cv."vehicleId" IN (${Prisma.join(vehicles)}) ORDER BY cv.id FOR UPDATE OF cv`;
  }
}

async function loadExisting(db: Db, organizationId: string, records: ImportRecord[]): Promise<ExistingAccount[]> {
  const accounts = await db.collectionAccount.findMany({
    where: { organizationId, OR: [{ archivedAt: null }, { externalAccountId: { in: records.map(row => row.externalAccountId) } }] },
    select: {
      id: true, externalAccountId: true, customerId: true, suggestedCustomerId: true, vehicleId: true, closedStatus: true, archivedAt: true,
      lastImportRunId: true, missingFromImportAt: true, dealNumber: true, buyerNameRaw: true, contractDate: true, vehicleDescriptionRaw: true, stockNumberRaw: true,
      amountDueCents: true, totalBalanceCents: true, daysPastDue: true, paymentAmountCents: true, version: true,
      snapshots: { where: { organizationId, importRun: { organizationId, status: "COMMITTED", profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key } }, orderBy: [{ asOfDate: "desc" }, { importRun: { committedAt: "desc" } }, { createdAt: "desc" }, { id: "desc" }], take: 1 }
    }
  });
  return accounts.map(account => {
    const s = account.snapshots[0];
    return {
      id: account.id,
      externalAccountId: account.externalAccountId,
      customerId: account.customerId,
      suggestedCustomerId: account.suggestedCustomerId,
      vehicleId: account.vehicleId,
      closed: Boolean(account.closedStatus),
      archived: Boolean(account.archivedAt),
      missingFromImport: Boolean(account.missingFromImportAt),
      // Only a snapshot tied to a committed, organization-scoped financial
      // import establishes source ownership; legacy missing/last-run flags do not.
      previouslyReported: Boolean(s),
      sourceSnapshotId: s?.id ?? null,
      version: account.version,
      sourceProjection: [account.lastImportRunId, account.daysPastDue, account.amountDueCents, account.totalBalanceCents, account.paymentAmountCents, account.buyerNameRaw, account.dealNumber, toYmd(account.contractDate), account.vehicleDescriptionRaw, account.stockNumberRaw],
      latest: s ? {
        totalBalanceCents: s.totalBalanceCents, amountDueCents: s.amountDueCents, daysPastDue: s.daysPastDue,
        paymentDueDate: toYmd(s.paymentDueDate), dmsRepoStatus: s.dmsRepoStatus, dmsAccountStatus: s.dmsAccountStatus,
        lateCents: s.lateCents, paymentsRemaining: s.paymentsRemaining, promiseDate: toYmd(s.promiseDateFromDms),
        contractDate: toYmd(account.contractDate), dealNumber: account.dealNumber, buyerName: account.buyerNameRaw, vehicleDescription: account.vehicleDescriptionRaw, stockNumber: account.stockNumberRaw,
        dmsInsuranceStatus: s.dmsInsuranceStatus, dmsAutopayStatus: s.dmsAutopayStatus, dmsCollectorName: s.dmsCollectorName, dmsLenderType: s.dmsLenderType,
        downCents: s.downCents, principalCents: s.principalCents, interestCents: s.interestCents, otherCents: s.otherCents, sideNoteCents: s.sideNoteCents, creditCents: s.creditCents, paymentAmountCents: s.paymentAmountCents
      } : null
    };
  });
}

/** Hash the exact source/canonical-link evidence presented to the manager; do
 * not bind unrelated local-only contacts, assignments, or workflow activity. */
async function sourceBaseline(db: Db, organizationId: string, existing: ExistingAccount[], matches: Map<string, RowMatch>, graceDays: number) {
  const latest = await db.collectionsImportRun.findFirst({ where: { organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, status: "COMMITTED" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true } });
  const order = ([a]: [string, unknown], [b]: [string, unknown]) => a < b ? -1 : a > b ? 1 : 0;
  const accounts = existing.filter(account => account.previouslyReported || matches.has(account.externalAccountId)).map(account => [account.externalAccountId, [account.id, account.sourceSnapshotId, account.sourceProjection, account.customerId, account.vehicleId, account.suggestedCustomerId, account.closed, account.archived, account.missingFromImport, account.previouslyReported, account.latest ? COMPARED_FIELDS.map(field => account.latest![field] ?? null) : null]] as [string, unknown]).sort(order);
  return createHash("sha256").update(JSON.stringify([organizationId, latest?.id ?? null, graceDays, accounts, Array.from(matches).sort(order)])).digest("hex");
}

function assertNoAccountCollision(existing: ExistingAccount[], records: ImportRecord[]) {
  if (existing.some(account => account.archived)) throw new CollectionsError("A source AccountId matches an archived account. Resolve that archive conflict before importing the complete report. No accounts were changed.", 409);
  const ids = new Set(records.map(row => row.externalAccountId));
  if (existing.some(account => !account.previouslyReported && ids.has(account.externalAccountId))) {
    throw new CollectionsError("A source AccountId matches a locally originated account. Verify the account identity and source ownership in reconciliation before importing. No accounts were changed.", 409);
  }
}

/** A shortened export must not erase known source evidence by omitting a column.
 * Blank values in a present column retain the established report semantics. */
function assertKnownColumnsPresent(headers: string[], records: ImportRecord[], existing: ExistingAccount[]) {
  const provided = new Set(headers.map(normalizeHeader));
  const byKey = new Set(records.map(record => record.externalAccountId));
  const missingKnown = DEALERCENTER_ACTIVE_ACCOUNTS.fields.filter(field => {
    if (field.columns.some(column => provided.has(normalizeHeader(column)))) return false;
    const sourceField = COMPARED_FIELDS.find(key => key === field.field);
    return sourceField && existing.some(account => {
      const value = account.latest?.[sourceField];
      return byKey.has(account.externalAccountId) && value !== undefined && value !== null && value !== "" && value !== 0;
    });
  });
  if (missingKnown.length) throw new CollectionsError(`This export omits previously reported source columns (${missingKnown.map(field => field.columns[0]).join(", ")}). Export the complete Active Accounts report; existing evidence must not be replaced by blank or zero values.`, 409);
}

async function storeImportFile(organizationId: string, actorId: string, runId: string, fileName: string, bytes: Uint8Array) {
  if (!isStorageReady()) return null;
  const contentType = fileName.toLowerCase().endsWith(".csv") ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const stored = await storeRestrictedDocument({ organizationId, actorId, ownerType: "COLLECTIONS_IMPORT", ownerId: runId, ownerLabel: "Collections · Source import", documentType: "COLLECTIONS_IMPORT_FILE", fileName, contentType, bytes });
  return stored.documentId;
}

export type PreviewResult = {
  runId: string;
  status: "PREVIEW" | "FAILED";
  asOfDate: string;
  summary: PreviewSummary | null;
  errors: ParseIssue[];
  unknownColumns: string[];
  fileStored: boolean;
};

async function assertCurrentSnapshot(db: Db, organizationId: string, asOf: Date) {
  const newer = await db.collectionsImportRun.findFirst({
    where: { organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, status: "COMMITTED", asOfDate: { gt: asOf } },
    orderBy: { asOfDate: "desc" },
    select: { asOfDate: true }
  });
  if (newer) throw new CollectionsError(
    "A newer Active Accounts report (" + toYmd(newer.asOfDate) + ") has already been imported. Export the latest report before updating the Collections queue. No accounts were changed.",
    409
  );
}

export async function previewCollectionsImport(
  actor: AuthenticatedUser | null,
  input: { fileName: string; bytes: Uint8Array; asOfDate?: string | null },
  clock = new Date()
): Promise<PreviewResult> {
  const access = await collectionsAccess(actor, "IMPORT");
  const fileName = input.fileName.trim().slice(0, 200) || "import";
  if (input.bytes.byteLength < 1) throw new CollectionsError("The file is empty.");
  if (input.bytes.byteLength > MAX_IMPORT_BYTES) throw new CollectionsError("The file is larger than 10 MB. Export only the Active Accounts report.", 413);
  const fileHash = createHash("sha256").update(input.bytes).digest("hex");
  const already = await prisma.collectionsImportRun.findFirst({ where: { organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, fileHash, status: "COMMITTED" }, select: { committedAt: true } });
  if (already) throw new CollectionsError(`This exact file was already imported${already.committedAt ? ` on ${already.committedAt.toLocaleDateString("en-US", { timeZone: "America/Chicago" })}` : ""}. Nothing was changed.`, 409);

  const reportDate = resolveActiveAccountsDate(fileName, input.asOfDate, chicagoToday(clock));
  let table;
  try {
    table = await readTable(input.bytes, fileName, DEALERCENTER_ACTIVE_ACCOUNTS);
  } catch (error) {
    throw new CollectionsError(error instanceof Error && error.message.startsWith("Upload a") ? error.message : "The file couldn't be read. Export it again from the source system as .xlsx or .csv.");
  }
  if (isSupplementalReport(table)) throw new CollectionsError("This is a customer and vehicle details report. Use the supplementary import workflow; this report cannot update financial balances.");
  const parsed = parseTable(table, DEALERCENTER_ACTIVE_ACCOUNTS);
  const runId = randomUUID();
  // Active Accounts is a complete financial snapshot. Skipping a bad row would
  // falsely mark that account missing, and accepting a duplicate chooses one
  // competing balance arbitrarily. Every issue must be corrected in the source.
  if (!parsed.rows.length || parsed.errors.length) {
    if (!parsed.errors.length) parsed.errors.push({ rowNumber: null, message: "No account rows were found. Export the complete Active Accounts report, not a blank file or a header-only template." });
    const asOfDate = reportDate.date ?? chicagoToday(clock);
    await prisma.collectionsImportRun.create({
      data: { id: runId, organizationId: access.organizationId, fileName, fileHash, uploadedByUserId: access.actor.id, asOfDate: dateOnly(asOfDate), status: "FAILED", finishedAt: new Date(), totalRows: table.rows.length, errorCount: parsed.errors.length, errorDetails: json(parsed.errors), unknownColumns: json(parsed.unknownColumns) }
    });
    return { runId, status: "FAILED", asOfDate, summary: null, errors: parsed.errors, unknownColumns: parsed.unknownColumns, fileStored: false };
  }

  if (reportDate.error || !reportDate.date) throw new CollectionsError(reportDate.error ?? "Choose the actual report date.");
  const asOfDate = reportDate.date;
  await assertCurrentSnapshot(prisma, access.organizationId, dateOnly(asOfDate));
  const preview = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    await assertCurrentSnapshot(tx, access.organizationId, dateOnly(asOfDate));
    const duplicate = await tx.collectionsImportRun.findFirst({ where: { organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, fileHash, status: "COMMITTED" }, select: { id: true } });
    if (duplicate) throw new CollectionsError("This exact file was already imported. Nothing was changed.", 409);
    const settings = await loadCollectionsSettings(access.organizationId, tx);
    const records = parsed.rows.map(row => toImportRecord(row, settings.graceDays));
    const [existing, matches] = await Promise.all([loadExisting(tx, access.organizationId, records), findMatches(tx, access.organizationId, records)]);
    assertNoAccountCollision(existing, records);
    assertKnownColumnsPresent(table.headers, records, existing);
    const result = buildPreview({ records, existing, matches, errorCount: 0 });
    const stored: StoredPreview = { rows: result.rows, missingAccountIds: result.missing.map(account => account.id), validatedReportDate: asOfDate, sourceBaseline: await sourceBaseline(tx, access.organizationId, existing, matches, settings.graceDays) };
    // Replace the previous preview atomically; a failed upload never cancels it.
    await tx.collectionsImportRun.updateMany({ where: { organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, status: "PREVIEW" }, data: { status: "CANCELLED", finishedAt: new Date(), previewRows: Prisma.DbNull } });
    await tx.collectionsImportRun.create({
      data: {
        id: runId, organizationId: access.organizationId, fileName, fileHash, uploadedByUserId: access.actor.id, asOfDate: dateOnly(asOfDate),
        status: "PREVIEW", totalRows: table.rows.length, createdCount: result.summary.created, updatedCount: result.summary.updated,
        unchangedCount: result.summary.unchanged, needsReviewCount: result.summary.needsReview, errorCount: 0,
        missingCount: result.summary.missing, totalBalanceCents: result.summary.totalBalanceCents,
        previewRows: json(stored), summary: json(result.summary), errorDetails: json([]), unknownColumns: json(parsed.unknownColumns)
      }
    });
    return result;
  }, { timeout: 120_000, maxWait: 10_000 });
  let fileStored = false;
  try {
    const documentId = await storeImportFile(access.organizationId, access.actor.id, runId, fileName, input.bytes);
    if (documentId) {
      await prisma.collectionsImportRun.update({ where: { id: runId }, data: { fileDocumentId: documentId } });
      fileStored = true;
    }
  } catch {
    // Storage problems never block the import; the run simply has no stored file.
  }
  return { runId, status: "PREVIEW", asOfDate, summary: preview.summary, errors: parsed.errors, unknownColumns: parsed.unknownColumns, fileStored };
}

export async function getImportPreview(actor: AuthenticatedUser | null, runId: string) {
  const access = await collectionsAccess(actor, "IMPORT");
  const run = await prisma.collectionsImportRun.findFirst({ where: { id: runId, organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key } });
  if (!run) throw new CollectionsError("This import isn't available.", 404);
  const stored = (run.previewRows ?? { rows: [], missingAccountIds: [] }) as unknown as StoredPreview;
  const issues = (run.errorDetails ?? []) as ParseIssue[];
  const integrityIssue = run.status === "PREVIEW" && !issues.length
    ? run.errorCount > 0 ? "This older preview contains row issues. Export a corrected complete report again."
      : toYmd(run.asOfDate)! > chicagoToday() ? "The report date cannot be in the future. Select its actual date and preview again."
      : storedPreviewIssue(stored, run)
    : null;
  const errors = integrityIssue ? [{ rowNumber: null, message: integrityIssue }] : issues;
  const missing = !errors.length && Array.isArray(stored.missingAccountIds) && stored.missingAccountIds.length
    ? await prisma.collectionAccount.findMany({ where: { organizationId: access.organizationId, id: { in: stored.missingAccountIds } }, select: { id: true, externalAccountId: true, buyerNameRaw: true, dealNumber: true } })
    : [];
  const blockedIdentityRows = run.status === "PREVIEW" && !errors.length ? stored.rows.filter(row => row.identityConflict).length : 0;
  return {
    id: run.id, status: run.status, fileName: run.fileName, asOfDate: toYmd(run.asOfDate), createdAt: run.createdAt.toISOString(), fileStored: Boolean(run.fileDocumentId),
    summary: run.summary as PreviewSummary | null, errors, blockedIdentityRows, unknownColumns: (run.unknownColumns ?? []) as string[],
    rows: (!errors.length && Array.isArray(stored.rows) ? stored.rows : []).map(row => ({
      rowNumber: row.rowNumber, externalAccountId: row.externalAccountId, buyerName: row.buyerName, dealNumber: row.dealNumber,
      stockNumber: row.stockNumber, daysPastDue: row.daysPastDue, amountDueCents: row.amountDueCents, totalBalanceCents: row.totalBalanceCents,
      bucket: row.bucket, change: row.change, needsReview: row.needsReview, identityConflict: row.identityConflict, reviewReasons: row.reviewReasons, changedFields: row.changedFields
    })),
    missing
  };
}

export async function cancelCollectionsImport(actor: AuthenticatedUser | null, runId: string) {
  const access = await collectionsAccess(actor, "IMPORT");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const result = await tx.collectionsImportRun.updateMany({ where: { id: runId, organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, status: "PREVIEW" }, data: { status: "CANCELLED", finishedAt: new Date(), previewRows: Prisma.DbNull } });
    if (result.count !== 1) throw new CollectionsError("Only an import that is still in preview can be cancelled.", 409);
    return { cancelled: true };
  }, { timeout: 120_000, maxWait: 10_000 });
}

export type CommitResult = { runId: string; created: number; updated: number; unchanged: number; needsReview: number; missing: number; dmsPromisesCreated: number; accountIds: string[] };

export async function commitCollectionsImport(actor: AuthenticatedUser | null, runId: string, clock = new Date()): Promise<CommitResult> {
  const access = await collectionsAccess(actor, "IMPORT");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    const run = await tx.collectionsImportRun.findFirst({ where: { id: runId, organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key } });
    if (!run) throw new CollectionsError("This import isn't available.", 404);
    if (run.status !== "PREVIEW") throw new CollectionsError(`This import is already ${run.status.toLowerCase()}. Upload the file again to start over.`, 409);
    if (run.errorCount > 0) throw new CollectionsError("This preview contains row issues from an earlier import. Export a corrected complete report and preview it again. No accounts were changed.", 409);
    if (toYmd(run.asOfDate)! > chicagoToday(clock)) throw new CollectionsError("The report date cannot be in the future. Export or select the actual report date and preview again.", 409);
    const duplicate = await tx.collectionsImportRun.findFirst({ where: { organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, fileHash: run.fileHash, status: "COMMITTED" }, select: { id: true } });
    if (duplicate) throw new CollectionsError("This exact file was already imported. Nothing was changed.", 409);
    await assertCurrentSnapshot(tx, access.organizationId, run.asOfDate);
    const stored = run.previewRows as unknown as StoredPreview;
    const integrityIssue = storedPreviewIssue(stored, run);
    if (integrityIssue) throw new CollectionsError(integrityIssue, 409);
    const settings = await loadCollectionsSettings(access.organizationId, tx);
    const initialMatches = await findMatches(tx, access.organizationId, stored.rows);
    await lockMatchEvidence(tx, access.organizationId, initialMatches);
    const [sourceAccounts, sourceMatches] = await Promise.all([loadExisting(tx, access.organizationId, stored.rows), findMatches(tx, access.organizationId, stored.rows)]);
    assertNoAccountCollision(sourceAccounts, stored.rows);
    // If an entirely new candidate appeared while waiting on locks, it was not
    // locked and cannot be used by this confirmation. Require a fresh preview.
    if ([...sourceMatches].some(([id, match]) => {
      const initial = initialMatches.get(id);
      return initial?.vehicleId !== match.vehicleId || initial?.suggestedCustomerId !== match.suggestedCustomerId || initial?.suggestionSource !== match.suggestionSource;
    })) throw new CollectionsError("The source identity candidates changed during confirmation. Upload and review the complete report again. No accounts were changed.", 409);
    if (await sourceBaseline(tx, access.organizationId, sourceAccounts, sourceMatches, settings.graceDays) !== stored.sourceBaseline) {
      throw new CollectionsError("The source or identity evidence changed after preview. Upload and review the complete report again. No accounts were changed.", 409);
    }
    const freshPreview = buildPreview({ records: stored.rows, existing: sourceAccounts, matches: sourceMatches, errorCount: 0 });
    const sourceByExternal = new Map(sourceAccounts.map(account => [account.externalAccountId, account]));
    if (freshPreview.rows.some(row => hasLinkedIdentityConflict(row, sourceByExternal.get(row.externalAccountId), row.match))) {
      throw new CollectionsError("A linked account's reported buyer, vehicle or deal evidence conflicts with its existing identity. Resolve the discrepancy at the source and review a fresh report. No accounts were changed.", 409);
    }
    if (JSON.stringify([...freshPreview.missing.map(account => account.id)].sort()) !== JSON.stringify([...stored.missingAccountIds].sort())) {
      throw new CollectionsError("The missing-account evidence changed after preview. Upload and review the complete report again. No accounts were changed.", 409);
    }
    const now = new Date();
    const asOf = run.asOfDate;
    const result: CommitResult = { runId, created: 0, updated: 0, unchanged: 0, needsReview: 0, missing: 0, dmsPromisesCreated: 0, accountIds: [] };

    const existing = await tx.collectionAccount.findMany({ where: { organizationId: access.organizationId, externalAccountId: { in: stored.rows.map(row => row.externalAccountId) } } });
    const byExternal = new Map(existing.map(account => [account.externalAccountId, account]));
    const sourceById = new Map(sourceAccounts.map(account => [account.id, account]));
    const repoById = new Map<string, string | null>();

    for (const row of freshPreview.rows) {
      const current = byExternal.get(row.externalAccountId);
      const common = {
        dealNumber: row.dealNumber,
        contractDate: row.contractDate ? dateOnly(row.contractDate) : null,
        buyerNameRaw: row.buyerName,
        vehicleDescriptionRaw: row.vehicleDescription,
        stockNumberRaw: row.stockNumber,
        daysPastDue: row.daysPastDue,
        bucket: row.bucket,
        amountDueCents: row.amountDueCents,
        totalBalanceCents: row.totalBalanceCents,
        ...(row.paymentAmountCents !== null ? { paymentAmountCents: row.paymentAmountCents } : {}),
        lastImportedAt: now,
        lastImportRunId: runId,
        missingFromImportAt: null,
        missingFromImportRunId: null
      };
      let accountId: string;
      if (!current) {
        const created = await tx.collectionAccount.create({
          data: {
            ...common,
            organizationId: access.organizationId,
            externalAccountId: row.externalAccountId,
            // Account type is never taken from the file (LenderType says BHPH for everything).
            accountType: "LEASE_TO_OWN",
            vehicleId: row.match.vehicleId,
            suggestedCustomerId: row.match.suggestedCustomerId,
            consentDate: row.contractDate ? dateOnly(row.contractDate) : null,
            assignedCollectorUserId: access.actor.id
          }
        });
        accountId = created.id;
        result.created += 1;
        await recordAccountEvent(tx, { organizationId: access.organizationId, accountId, userId: access.actor.id, type: "IMPORT_CREATED", after: { externalAccountId: row.externalAccountId, importRunId: runId } });
      } else {
        accountId = current.id;
        const applied = await tx.collectionAccount.updateMany({
          where: { id: current.id, organizationId: access.organizationId, version: sourceById.get(current.id)?.version ?? -1 },
          data: {
            ...common,
            // Only fill links that are still empty; never replace what the owner confirmed.
            ...(!current.vehicleId && row.match.vehicleId ? { vehicleId: row.match.vehicleId } : {}),
            ...(!current.customerId && !current.suggestedCustomerId && row.match.suggestedCustomerId ? { suggestedCustomerId: row.match.suggestedCustomerId } : {}),
            version: { increment: 1 }
          }
        });
        if (applied.count !== 1) throw new CollectionsError("An account changed during import confirmation. Review the complete report again. No accounts were changed.", 409);
        if (row.change === "UPDATED" || current.missingFromImportAt) {
          result.updated += 1;
          await recordAccountEvent(tx, {
            organizationId: access.organizationId, accountId, userId: access.actor.id, type: "IMPORT_UPDATED", reason: `Source import ${toYmd(asOf)}`,
            before: { daysPastDue: current.daysPastDue, amountDueCents: current.amountDueCents, totalBalanceCents: current.totalBalanceCents, missingFromImportAt: current.missingFromImportAt },
            after: { daysPastDue: row.daysPastDue, amountDueCents: row.amountDueCents, totalBalanceCents: row.totalBalanceCents, changedFields: row.changedFields, importRunId: runId }
          });
        } else {
          result.unchanged += 1;
        }
      }
      if (row.needsReview) result.needsReview += 1;
      result.accountIds.push(accountId);
      repoById.set(accountId, row.dmsRepoStatus);
      await tx.collectionAccountSnapshot.create({
        data: {
          organizationId: access.organizationId, accountId, importRunId: runId, asOfDate: asOf,
          downCents: row.downCents, principalCents: row.principalCents, interestCents: row.interestCents, otherCents: row.otherCents,
          lateCents: row.lateCents, sideNoteCents: row.sideNoteCents, creditCents: row.creditCents, totalBalanceCents: row.totalBalanceCents,
          amountDueCents: row.amountDueCents, paymentAmountCents: row.paymentAmountCents,
          paymentDueDate: row.paymentDueDate ? dateOnly(row.paymentDueDate) : null, daysPastDue: row.daysPastDue,
          paymentsRemaining: row.paymentsRemaining, promiseDateFromDms: row.promiseDate ? dateOnly(row.promiseDate) : null,
          dmsAccountStatus: row.dmsAccountStatus, dmsRepoStatus: row.dmsRepoStatus, dmsInsuranceStatus: row.dmsInsuranceStatus,
          dmsAutopayStatus: row.dmsAutopayStatus, dmsCollectorName: row.dmsCollectorName, dmsLenderType: row.dmsLenderType, bucket: row.bucket
        }
      });
      // A DealerCenter promise date with no matching open promise becomes a tracked promise.
      if (row.promiseDate) {
        const promiseDate = dateOnly(row.promiseDate);
        const open = await tx.paymentPromise.findFirst({ where: { accountId, status: "OPEN", promisedDate: promiseDate }, select: { id: true } });
        const seen = await tx.paymentPromise.findFirst({ where: { accountId, source: "IMPORTED_FROM_DMS", promisedDate: promiseDate }, select: { id: true } });
        if (!open && !seen) {
          await tx.paymentPromise.create({
            data: { organizationId: access.organizationId, accountId, promisedAmountCents: row.amountDueCents, promisedDate: promiseDate, source: "IMPORTED_FROM_DMS", baselineAmountDueCents: row.amountDueCents, baselineDaysPastDue: row.daysPastDue }
          });
          result.dmsPromisesCreated += 1;
        }
      }
    }

    // Accounts that were active but are missing from this file: flag, never delete.
    const missingIds = stored.missingAccountIds;
    if (missingIds.length) {
      const toFlag = await tx.collectionAccount.findMany({ where: { organizationId: access.organizationId, id: { in: missingIds }, archivedAt: null, closedStatus: null }, select: { id: true, missingFromImportAt: true, version: true } });
      if (toFlag.length !== missingIds.length || toFlag.some(account => sourceById.get(account.id)?.version !== account.version)) {
        throw new CollectionsError("A missing account changed during import confirmation. Review the complete report again. No accounts were changed.", 409);
      }
      for (const account of toFlag) {
        if (!account.missingFromImportAt) {
          const flagged = await tx.collectionAccount.updateMany({ where: { id: account.id, organizationId: access.organizationId, archivedAt: null, closedStatus: null, missingFromImportAt: null, version: sourceById.get(account.id)?.version ?? -1 }, data: { missingFromImportAt: now, missingFromImportRunId: runId, version: { increment: 1 } } });
          if (flagged.count !== 1) throw new CollectionsError("A missing account changed during import confirmation. Review the complete report again. No accounts were changed.", 409);
          await recordAccountEvent(tx, { organizationId: access.organizationId, accountId: account.id, userId: access.actor.id, type: "NOT_IN_LATEST_IMPORT", reason: "Missing from the latest source import. Confirm whether it was paid off, closed or repossessed.", after: { importRunId: runId } });
        }
        result.missing += 1;
      }
    }

    // Status from the new snapshots plus workflow state.
    const states = await loadWorkflowState(tx, access.organizationId, result.accountIds);
    const fresh = await tx.collectionAccount.findMany({ where: { id: { in: result.accountIds } }, select: { id: true, daysPastDue: true, closedStatus: true, status: true } });
    for (const account of fresh) {
      const next = statusFor(account, repoById.get(account.id) ?? null, states.get(account.id), settings);
      if (next.status !== account.status) {
        await tx.collectionAccount.update({ where: { id: account.id }, data: { status: next.status } });
        await recordAccountEvent(tx, { organizationId: access.organizationId, accountId: account.id, type: "STATUS_CHANGE", before: { status: account.status }, after: { status: next.status }, reason: "Source import" });
      }
    }

    await tx.collectionsImportRun.update({
      where: { id: runId },
      data: {
        status: "COMMITTED", committedAt: now, committedByUserId: access.actor.id, finishedAt: now,
        createdCount: result.created, updatedCount: result.updated, unchangedCount: result.unchanged,
        needsReviewCount: result.needsReview, missingCount: result.missing, previewRows: Prisma.DbNull
      }
    });
    await recordAccountEvent(tx, { organizationId: access.organizationId, type: "IMPORT_AUTOMATION_PENDING", reason: runId, userId: access.actor.id, after: { importRunId: runId } });
    return result;
  }, { timeout: 120_000, maxWait: 10_000 });
}

export async function listCollectionsImports(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "IMPORT");
  const runs = await prisma.collectionsImportRun.findMany({
    where: { organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key },
    orderBy: { createdAt: "desc" },
    take: 30,
    select: { id: true, fileHash: true, fileName: true, status: true, asOfDate: true, createdAt: true, committedAt: true, totalRows: true, createdCount: true, updatedCount: true, unchangedCount: true, needsReviewCount: true, errorCount: true, missingCount: true, totalBalanceCents: true, fileDocumentId: true }
  });
  const recovery = await listCollectionsImportRecovery(actor, runs, access.organizationId);
  return runs.map(run => ({ id: run.id, fileName: run.fileName, status: run.status, asOfDate: toYmd(run.asOfDate), createdAt: run.createdAt.toISOString(), committedAt: run.committedAt?.toISOString() ?? null, totalRows: run.totalRows, createdCount: run.createdCount, updatedCount: run.updatedCount, unchangedCount: run.unchangedCount, needsReviewCount: run.needsReviewCount, errorCount: run.errorCount, missingCount: run.missingCount, totalBalanceCents: run.totalBalanceCents, fileDocumentId: run.fileDocumentId, fileStored: Boolean(run.fileDocumentId), recovery: recovery.get(run.id) ?? null }));
}
