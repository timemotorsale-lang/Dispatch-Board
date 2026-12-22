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
import { MAX_IMPORT_BYTES, parseTable, readTable, type ParseIssue } from "../import/parse";
import { buildPreview, nameKey, toImportRecord, type ExistingAccount, type ImportRecord, type PreviewRow, type PreviewSummary, type RowMatch } from "../import/preview";
import { resolveActiveAccountsDate } from "../import/report-date";
import { isSupplementalReport } from "../import/supplemental";
import { DEALERCENTER_ACTIVE_ACCOUNTS } from "../import/profiles";
import { collectionsAccess, recordAccountEvent } from "./access";
import { isStorageReady, storeRestrictedDocument } from "./documents";
import { loadWorkflowState, statusFor } from "./account-state";
import { loadCollectionsSettings } from "./settings-store";
import { listCollectionsImportRecovery } from "@/server/migration/import-receipts";

type Db = Prisma.TransactionClient;

export type StoredPreview = { rows: PreviewRow[]; missingAccountIds: string[]; validatedReportDate?: string };

function storedPreviewIssue(stored: StoredPreview | null, run: { asOfDate: Date; fileName: string; totalRows: number }) {
  if (!Array.isArray(stored?.rows) || stored.rows.length === 0 || stored.rows.length !== run.totalRows || !Array.isArray(stored.missingAccountIds)) {
    return "The preview is incomplete. Upload the full Active Accounts report again.";
  }
  const ids = new Set(stored.rows.map(row => row?.externalAccountId));
  if (ids.size !== stored.rows.length || [...ids].some(id => typeof id !== "string" || !id.trim())) return "This preview has invalid or repeated AccountIds. Upload the corrected complete report again.";
  const asOf = toYmd(run.asOfDate);
  if ((stored.validatedReportDate ?? dateFromFileName(run.fileName)) !== asOf) return "This older preview does not have a verified report date. Select the actual data-as-of date and upload again.";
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
      where: { organizationId, mergedIntoVehicleId: null, stockNumberNormalized: { in: [...new Set(stockKeys.values())] } },
      select: { id: true, stockNumberNormalized: true, customerRelationships: { where: { effectiveTo: null }, orderBy: { effectiveFrom: "desc" }, take: 1, select: { customerId: true } } }
    })
    : [];
  const vehicleByStock = new Map(vehicles.map(vehicle => [vehicle.stockNumberNormalized, vehicle]));
  const customers = await db.customer.findMany({ where: { organizationId, mergedIntoCustomerId: null }, select: { id: true, displayName: true } });
  const byName = new Map<string, string[]>();
  for (const customer of customers) {
    const key = nameKey(customer.displayName);
    byName.set(key, [...(byName.get(key) ?? []), customer.id]);
  }
  for (const record of records) {
    const vehicle = vehicleByStock.get(stockKeys.get(record.externalAccountId) ?? "");
    const vehicleCustomer = vehicle?.customerRelationships[0]?.customerId ?? null;
    const nameMatches = byName.get(nameKey(record.buyerName)) ?? [];
    matches.set(record.externalAccountId, {
      vehicleId: vehicle?.id ?? null,
      suggestedCustomerId: vehicleCustomer ?? (nameMatches.length === 1 ? nameMatches[0] : null),
      suggestionSource: vehicleCustomer ? "VEHICLE" : nameMatches.length === 1 ? "NAME" : null
    });
  }
  return matches;
}

async function loadExisting(db: Db, organizationId: string): Promise<ExistingAccount[]> {
  const accounts = await db.collectionAccount.findMany({
    where: { organizationId, archivedAt: null },
    select: {
      id: true, externalAccountId: true, customerId: true, vehicleId: true, closedStatus: true,
      snapshots: { orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1 }
    }
  });
  return accounts.map(account => {
    const s = account.snapshots[0];
    return {
      id: account.id,
      externalAccountId: account.externalAccountId,
      customerId: account.customerId,
      vehicleId: account.vehicleId,
      closed: Boolean(account.closedStatus),
      latest: s ? {
        totalBalanceCents: s.totalBalanceCents, amountDueCents: s.amountDueCents, daysPastDue: s.daysPastDue,
        paymentDueDate: toYmd(s.paymentDueDate), dmsRepoStatus: s.dmsRepoStatus, dmsAccountStatus: s.dmsAccountStatus,
        lateCents: s.lateCents, paymentsRemaining: s.paymentsRemaining, promiseDate: toYmd(s.promiseDateFromDms)
      } : null
    };
  });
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
  const settings = await loadCollectionsSettings(access.organizationId);
  const records = parsed.rows.map(row => toImportRecord(row, settings.graceDays));
  const preview = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${access.organizationId}`}))`;
    await assertCurrentSnapshot(tx, access.organizationId, dateOnly(asOfDate));
    const duplicate = await tx.collectionsImportRun.findFirst({ where: { organizationId: access.organizationId, profileKey: DEALERCENTER_ACTIVE_ACCOUNTS.key, fileHash, status: "COMMITTED" }, select: { id: true } });
    if (duplicate) throw new CollectionsError("This exact file was already imported. Nothing was changed.", 409);
    const [existing, matches] = await Promise.all([loadExisting(tx, access.organizationId), findMatches(tx, access.organizationId, records)]);
    const result = buildPreview({ records, existing, matches, errorCount: 0 });
    const stored: StoredPreview = { rows: result.rows, missingAccountIds: result.missing.map(account => account.id), validatedReportDate: asOfDate };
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
  return {
    id: run.id, status: run.status, fileName: run.fileName, asOfDate: toYmd(run.asOfDate), createdAt: run.createdAt.toISOString(), fileStored: Boolean(run.fileDocumentId),
    summary: run.summary as PreviewSummary | null, errors, unknownColumns: (run.unknownColumns ?? []) as string[],
    rows: (!errors.length && Array.isArray(stored.rows) ? stored.rows : []).map(row => ({
      rowNumber: row.rowNumber, externalAccountId: row.externalAccountId, buyerName: row.buyerName, dealNumber: row.dealNumber,
      stockNumber: row.stockNumber, daysPastDue: row.daysPastDue, amountDueCents: row.amountDueCents, totalBalanceCents: row.totalBalanceCents,
      bucket: row.bucket, change: row.change, needsReview: row.needsReview, reviewReasons: row.reviewReasons, changedFields: row.changedFields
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
  const settings = await loadCollectionsSettings(access.organizationId);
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
    const now = new Date();
    const asOf = run.asOfDate;
    const result: CommitResult = { runId, created: 0, updated: 0, unchanged: 0, needsReview: 0, missing: 0, dmsPromisesCreated: 0, accountIds: [] };

    const existing = await tx.collectionAccount.findMany({ where: { organizationId: access.organizationId, externalAccountId: { in: stored.rows.map(row => row.externalAccountId) } } });
    const byExternal = new Map(existing.map(account => [account.externalAccountId, account]));
    const repoById = new Map<string, string | null>();

    for (const row of stored.rows) {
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
        await recordAccountEvent(tx, { organizationId: access.organizationId, accountId, type: "IMPORT_CREATED", after: { externalAccountId: row.externalAccountId, importRunId: runId } });
      } else {
        accountId = current.id;
        await tx.collectionAccount.update({
          where: { id: current.id },
          data: {
            ...common,
            // Only fill links that are still empty; never replace what the owner confirmed.
            ...(!current.vehicleId && row.match.vehicleId ? { vehicleId: row.match.vehicleId } : {}),
            ...(!current.customerId && !current.suggestedCustomerId && row.match.suggestedCustomerId ? { suggestedCustomerId: row.match.suggestedCustomerId } : {}),
            version: { increment: 1 }
          }
        });
        if (row.change === "UPDATED" || current.missingFromImportAt) {
          result.updated += 1;
          await recordAccountEvent(tx, {
            organizationId: access.organizationId, accountId, type: "IMPORT_UPDATED", reason: `Source import ${toYmd(asOf)}`,
            before: { daysPastDue: current.daysPastDue, amountDueCents: current.amountDueCents, totalBalanceCents: current.totalBalanceCents, missingFromImportAt: current.missingFromImportAt },
            after: { daysPastDue: row.daysPastDue, amountDueCents: row.amountDueCents, totalBalanceCents: row.totalBalanceCents, changedFields: row.changedFields }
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
      const toFlag = await tx.collectionAccount.findMany({ where: { organizationId: access.organizationId, id: { in: missingIds }, closedStatus: null }, select: { id: true, missingFromImportAt: true } });
      for (const account of toFlag) {
        if (!account.missingFromImportAt) {
          await tx.collectionAccount.update({ where: { id: account.id }, data: { missingFromImportAt: now, missingFromImportRunId: runId, version: { increment: 1 } } });
          await recordAccountEvent(tx, { organizationId: access.organizationId, accountId: account.id, type: "NOT_IN_LATEST_IMPORT", reason: "Missing from the latest source import. Confirm whether it was paid off, closed or repossessed.", after: { importRunId: runId } });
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
  const recovery = await listCollectionsImportRecovery(actor, runs);
  return runs.map(run => ({ id: run.id, fileName: run.fileName, status: run.status, asOfDate: toYmd(run.asOfDate), createdAt: run.createdAt.toISOString(), committedAt: run.committedAt?.toISOString() ?? null, totalRows: run.totalRows, createdCount: run.createdCount, updatedCount: run.updatedCount, unchangedCount: run.unchangedCount, needsReviewCount: run.needsReviewCount, errorCount: run.errorCount, missingCount: run.missingCount, totalBalanceCents: run.totalBalanceCents, fileDocumentId: run.fileDocumentId, fileStored: Boolean(run.fileDocumentId), recovery: recovery.get(run.id) ?? null }));
}
