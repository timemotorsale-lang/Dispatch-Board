import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { collectionsAccess } from "@/features/collections/server/access";
import { CollectionsError } from "@/features/collections/config/permissions";
import { DirectoryImportError, resolveCustomerDirectoryImportScope } from "@/server/crm-next/customer-directory-import";
import { parseCustomerDirectory } from "@/server/crm-next/customer-directory-import-parser";
import { createIdentityMatcher } from "@/features/collections/domain/customer-reconciliation";
import { SUPPLEMENTAL_PROFILE, type SupplementalRow } from "@/features/collections/import/supplemental";
import { listMigrationReceipts } from "./import-receipts";
import { object } from "./receipt-domain";
import { persistDirectoryExceptions } from "./exception-write";

const statuses = ["OPEN", "RESOLVED", "REVIEWED"] as const;
const PAGE_SIZE = 25;
export const exceptionLabels: Record<string, string> = {
  POSSIBLE_DUPLICATE: "Possible duplicate", IDENTITY_REVIEW: "Identity evidence needed", IMPORT_FAILURE: "Import failure",
  SUPPLEMENTARY_REVIEW: "Unmatched supplementary row", HISTORICAL_CRM_BATCH: "Historical CRM review batch"
};

async function scope(actor: AuthenticatedUser | null) {
  if (!actor?.isActive) throw new CollectionsError("Sign in with an active staff account.", 401);
  const collection = await collectionsAccess(actor, "IMPORT").catch(error => {
    if (error instanceof CollectionsError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  });
  const crm = await resolveCustomerDirectoryImportScope(actor).catch(error => {
    if (error instanceof DirectoryImportError && [401, 403].includes(error.status)) return null;
    throw error;
  });
  if (!collection && !crm) throw new CollectionsError("Migration management access is required.", 403);
  const organizationId = collection?.organizationId ?? crm!.organizationId;
  if (crm && crm.organizationId !== organizationId) throw new CollectionsError("A single company assignment is required.", 403);
  return { actor, organizationId, sources: [...(collection ? ["FINANCIAL", "SUPPLEMENTARY"] : []), ...(crm ? ["CRM"] : [])] };
}
type Scope = Awaited<ReturnType<typeof scope>>;

async function audit(tx: Prisma.TransactionClient, access: Scope, id: string, eventType: string, reason: string, priorValue: Prisma.InputJsonValue, newValue: Prisma.InputJsonValue) {
  await tx.enterpriseAuditEvent.create({ data: { organizationId: access.organizationId, actorUserId: access.actor.id, domain: "DATA_MIGRATION", subjectType: "MIGRATION_EXCEPTION", subjectId: id, eventType, reason, priorValue, newValue, metadata: {}, correlationId: id } });
}

export async function synchronizeMigrationExceptions(actor: AuthenticatedUser | null) {
  const access = await scope(actor);
  const receipts = await listMigrationReceipts(actor);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${access.organizationId + ":migration-exceptions"}, 0))`;
    let created = 0, recovered = 0;
    const data: Prisma.MigrationExceptionCreateManyInput[] = [];
    for (const receipt of receipts) {
      if (!access.sources.includes(receipt.destination)) continue;
      if (receipt.status === "FAILED" && !receipt.recovery) {
        data.push({ organizationId: access.organizationId, sourceType: receipt.destination, sourceId: receipt.id, kind: "IMPORT_FAILURE", message: "Import failed. Review the original receipt and correct the report or mapping.", evidence: { fileName: receipt.fileName, errors: receipt.counts.errors } });
      } else if (receipt.status === "FAILED" && receipt.recovery) {
        const row = await tx.migrationException.findFirst({ where: { organizationId: access.organizationId, sourceType: receipt.destination, sourceId: receipt.id, kind: "IMPORT_FAILURE" } });
        if (row && row.status !== "RESOLVED") {
          const resolution = "EXACT_FILE_RECOVERY";
          const updated = await tx.migrationException.updateMany({ where: { id: row.id, organizationId: access.organizationId, version: row.version }, data: { status: "RESOLVED", resolution, resolutionReason: "Exact file committed in an authorized destination; original failure retained.", resolvedAt: new Date(), resolvedByUserId: access.actor.id, version: { increment: 1 } } });
          if (updated.count) {
            recovered++;
            await audit(tx, access, row.id, "MIGRATION_EXCEPTION_RECOVERED", "Verified exact file recovery", { status: row.status }, { status: "RESOLVED", resolution, recoveryReceiptId: receipt.recovery.receiptId });
          }
        }
      } else if (receipt.destination === "CRM" && receipt.status === "COMMITTED") {
        const skipped = (receipt.counts.review ?? 0) + (receipt.counts.existing ?? 0);
        if (!skipped) continue;
        const persisted = await tx.migrationException.count({ where: { organizationId: access.organizationId, sourceType: "CRM", sourceId: receipt.id, sourceRow: { gt: 0 } } });
        if (persisted < skipped) data.push({ organizationId: access.organizationId, sourceType: "CRM", sourceId: receipt.id, kind: "HISTORICAL_CRM_BATCH", message: "Earlier import retained totals only. Individual skipped rows cannot be reconstructed safely from this receipt.", evidence: { fileName: receipt.fileName, skipped, persisted } });
      } else if (receipt.destination === "SUPPLEMENTARY" && receipt.status === "COMMITTED" && (receipt.counts.review ?? 0) > 0) {
        const run = await tx.collectionsImportRun.findFirst({ where: { organizationId: access.organizationId, id: receipt.id, profileKey: SUPPLEMENTAL_PROFILE, status: "COMMITTED" }, select: { previewRows: true } });
        if (!Array.isArray(run?.previewRows)) continue;
        for (const row of run.previewRows as unknown as SupplementalRow[]) {
          if (row.disposition !== "REVIEW" || !Number.isSafeInteger(row.rowNumber) || row.rowNumber < 1) continue;
          data.push({ organizationId: access.organizationId, sourceType: "SUPPLEMENTARY", sourceId: receipt.id, sourceRow: row.rowNumber, kind: "SUPPLEMENTARY_REVIEW", message: row.reason.slice(0, 500), evidence: { fileName: receipt.fileName } });
        }
      }
    }
    for (let i = 0; i < data.length; i += 200) created += (await tx.migrationException.createMany({ data: data.slice(i, i + 200), skipDuplicates: true })).count;
    if (created) await audit(tx, access, access.organizationId, "MIGRATION_EXCEPTIONS_SYNCHRONIZED", "Materialize authorized source receipt exceptions", {}, { created });
    return { created, recovered };
  }, { timeout: 120_000 });
}

/** Older CRM receipts did not retain skipped row evidence. The identical file and
 * original per-created-row audit trail can prove which source rows were excluded.
 * Restoring evidence never invokes the CRM import or changes customer records. */
export async function restoreHistoricalDirectoryExceptions(actor: AuthenticatedUser | null, input: { receiptId: string; fileName: string; bytes: Uint8Array }) {
  const access = await scope(actor);
  if (!access.sources.includes("CRM")) throw new CollectionsError("CRM directory import management access is required.", 403);
  const fileHash = createHash("sha256").update(input.bytes).digest("hex");
  const where = { id: input.receiptId, organizationId: access.organizationId, domain: "UNIFIED_CRM", subjectType: "CUSTOMER_DIRECTORY_IMPORT", eventType: "CRM_CUSTOMER_DIRECTORY_IMPORTED" };
  const receipt = await prisma.enterpriseAuditEvent.findFirst({ where });
  if (!receipt) throw new CollectionsError("Original receipt not found.", 404);
  if (receipt.subjectId !== fileHash) throw new CollectionsError("The selected file does not exactly match the original import. Choose the original workbook.", 409);
  let parsed: Awaited<ReturnType<typeof parseCustomerDirectory>>;
  try { parsed = await parseCustomerDirectory(input.bytes, input.fileName); }
  catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Unable to read the workbook."); }
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${access.organizationId + ":migration-exceptions"}, 0))`;
    const saved = await tx.enterpriseAuditEvent.findFirst({ where });
    if (!saved || saved.subjectId !== fileHash) throw new CollectionsError("Original receipt changed. Refresh before trying again.", 409);
    const summary = object(saved.newValue), metadata = object(saved.metadata);
    const created = summary.new;
    const skipped = typeof summary.existing === "number" && typeof summary.review === "number" ? summary.existing + summary.review : -1;
    if (typeof created !== "number" || !Number.isSafeInteger(created) || created < 0 || !Number.isSafeInteger(skipped) || skipped < 0 || created + skipped !== parsed.customers.length || summary.total !== parsed.customers.length || metadata.reportDate !== parsed.reportDate) throw new CollectionsError("The original receipt counts or report date cannot prove the excluded rows.", 409);
    const prior = await tx.migrationException.count({ where: { organizationId: access.organizationId, sourceType: "CRM", sourceId: saved.id, sourceRow: { gt: 0 } } });
    if (prior === skipped) return { restored: 0, alreadyPresent: prior };
    if (prior > 0) throw new CollectionsError("Partial row evidence requires administrator review; no records were changed.", 409);
    const auditRows = await tx.enterpriseAuditEvent.findMany({ where: { organizationId: access.organizationId, domain: "UNIFIED_CRM", subjectType: "CUSTOMER", eventType: "CRM_CUSTOMER_DIRECTORY_RECORD_CREATED", correlationId: saved.correlationId }, select: { metadata: true, subjectId: true } });
    const sourceRows = new Set(parsed.customers.map(r => r.row));
    const createdRows = new Set<number>();
    for (const event of auditRows) {
      const evidence = object(event.metadata), row = evidence.sourceRow;
      if (typeof row !== "number" || !sourceRows.has(row) || createdRows.has(row) || evidence.fileHash !== fileHash || evidence.reportDate !== parsed.reportDate) throw new CollectionsError("Original row audit does not match this workbook; no records were changed.", 409);
      createdRows.add(row);
    }
    if (auditRows.length !== created || new Set(auditRows.map(r => r.subjectId)).size !== created || createdRows.size !== created) throw new CollectionsError("Original creation audit is incomplete; no records were changed.", 409);
    const excluded = parsed.customers.filter(r => !createdRows.has(r.row));
    if (excluded.length !== skipped) throw new CollectionsError("Excluded row count differs from the original receipt.", 409);
    await persistDirectoryExceptions(tx, access.organizationId, saved.id, excluded.map(r => ({ ...r, result: "REVIEW", reason: "Excluded by the original import; exact file and original creation audit verified" })));
    const aggregate = await tx.migrationException.findFirst({ where: { organizationId: access.organizationId, sourceType: "CRM", sourceId: saved.id, kind: "HISTORICAL_CRM_BATCH" } });
    if (aggregate && aggregate.status !== "RESOLVED") {
      await tx.migrationException.update({ where: { id: aggregate.id }, data: { status: "RESOLVED", resolution: "DETAILS_RESTORED", resolutionReason: "Exact source file restored skipped-row evidence; review each row separately.", resolvedByUserId: access.actor.id, resolvedAt: new Date(), version: { increment: 1 } } });
    }
    await audit(tx, access, aggregate?.id ?? saved.id, "MIGRATION_HISTORICAL_EXCEPTIONS_RESTORED", "Verified original file and creation audit; restored excluded rows only", { persisted: 0 }, { persisted: excluded.length, receiptId: saved.id });
    return { restored: excluded.length, alreadyPresent: 0 };
  }, { timeout: 120_000 });
}

const customerWhere = (organizationId: string) => ({ organizationId, archivedAt: null, mergedIntoCustomerId: null, status: "ACTIVE" as const });
const customerSelect = { id: true, displayName: true, customerNumber: true, phoneNumber: true, email: true, updatedAt: true, contactPoints: { select: { type: true, normalizedValue: true } } } as const;
type CustomerEvidence = Prisma.CustomerGetPayload<{ select: typeof customerSelect }>;
function candidateReview(row: { id: string; version: number; evidence: Prisma.JsonValue }, customers: CustomerEvidence[], matcher: ReturnType<typeof createIdentityMatcher>) {
  const e = object(row.evidence);
  const str = (x: unknown) => typeof x === "string" ? x : null;
  if (!str(e.name)) return { candidates: [], evidenceKey: "" };
  const candidates = matcher({ buyerNameRaw: str(e.name)!, primaryPhone: str(e.phone), primaryEmail: str(e.email), sourcePhone: str(e.homePhone) });
  const relevant = new Set(candidates.map(c => c.id));
  const key = createHash("sha256").update(JSON.stringify([row.id, row.version, row.evidence, candidates, customers.filter(c => relevant.has(c.id)).map(c => [c.id, c.updatedAt, c.phoneNumber, c.email, c.contactPoints.map(p => [p.type, p.normalizedValue].join(":")).sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))] )).digest("hex");
  return { candidates, evidenceKey: key };
}

export async function listMigrationExceptions(actor: AuthenticatedUser | null, input: { status?: string; source?: string; page?: string; q?: string }) {
  const access = await scope(actor);
  const selectedStatus = statuses.find(s => s === input.status) ?? (input.status === "ALL" ? "ALL" : "OPEN");
  const selectedSource = access.sources.includes(input.source ?? "") ? input.source! : "ALL";
  const q = (input.q ?? "").trim().slice(0, 100);
  const base = { organizationId: access.organizationId, sourceType: { in: access.sources } };
  const where: Prisma.MigrationExceptionWhereInput = { ...base, ...(selectedStatus !== "ALL" ? { status: selectedStatus } : {}), ...(selectedSource !== "ALL" ? { sourceType: selectedSource } : {}), ...(q ? { OR: [{ message: { contains: q, mode: "insensitive" } }, { sourceId: q }, { evidence: { path: ["name"], string_contains: q, mode: "insensitive" } }, { evidence: { path: ["fileName"], string_contains: q, mode: "insensitive" } }] } : {}) };
  const [total, groups] = await Promise.all([prisma.migrationException.count({ where }), prisma.migrationException.groupBy({ by: ["status"], where: base, _count: { _all: true } })]);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.max(1, Math.min(pageCount, Number.parseInt(input.page ?? "1", 10) || 1));
  const rows = await prisma.migrationException.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE });
  const customers = rows.some(r => r.sourceType === "CRM" && r.sourceRow > 0 && r.status === "OPEN") ? await prisma.customer.findMany({ where: customerWhere(access.organizationId), select: customerSelect }) : [];
  const matcher = createIdentityMatcher(customers);
  return { total, page, pageCount, selectedStatus, selectedSource, q, sources: access.sources, counters: Object.fromEntries(groups.map(g => [g.status, g._count._all])),
    rows: rows.map(r => {
      const e = object(r.evidence);
      const label = typeof e.name === "string" ? e.name : typeof e.fileName === "string" ? e.fileName : "Source record";
      return { id: r.id, sourceType: r.sourceType, sourceId: r.sourceId, sourceRow: r.sourceRow, kind: r.kind, message: r.message, version: r.version,
        label, status: r.status, resolution: r.resolution, resolutionReason: r.resolutionReason, resolvedAt: r.resolvedAt?.toISOString() ?? null,
        ...(r.sourceType === "CRM" && r.sourceRow > 0 && r.status === "OPEN" ? candidateReview(r, customers, matcher) : { candidates: [], evidenceKey: "" })
      };
    })
  };
}

export async function resolveMigrationException(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await scope(actor);
  const { id, version, action, reason, customerId, evidenceKey, confirmed } = input;
  if (typeof id !== "string" || !Number.isInteger(version) || typeof reason !== "string" || reason.trim().length < 10 || reason.length > 500 || !["RETAIN_EXCLUDED", "VERIFIED_DUPLICATE", "REOPEN"].includes(String(action))) throw new CollectionsError("Select a valid review action and enter a 10-500 character evidence note.");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${access.organizationId + ":migration-exceptions"}, 0))`;
    const row = await tx.migrationException.findFirst({ where: { id, organizationId: access.organizationId, sourceType: { in: access.sources } } });
    if (!row) throw new CollectionsError("Exception not found.", 404);
    if (row.version !== version || (action === "REOPEN" ? row.status !== "REVIEWED" : row.status !== "OPEN")) throw new CollectionsError("Exception changed. Refresh before reviewing again.", 409);
    let next = "REVIEWED";
    let matchingCustomer: string | null = null;
    if (action === "REOPEN") next = "OPEN";
    if (action === "VERIFIED_DUPLICATE") {
      if (row.sourceType !== "CRM" || row.sourceRow < 1 || typeof customerId !== "string" || typeof evidenceKey !== "string" || confirmed !== true) throw new CollectionsError("Independent verification and a current suggested CRM customer are required.");
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Customer" WHERE "id" = ${customerId} AND "organizationId" = ${access.organizationId} AND "archivedAt" IS NULL AND "mergedIntoCustomerId" IS NULL AND "status" = 'ACTIVE' FOR UPDATE`;
      if (locked.length !== 1) throw new CollectionsError("Selected customer is no longer eligible.", 409);
      const customers = await tx.customer.findMany({ where: customerWhere(access.organizationId), select: customerSelect });
      const review = candidateReview(row, customers, createIdentityMatcher(customers));
      const candidate = review.candidates.find(c => c.id === customerId);
      if (!candidate?.suggested || !candidate.corroborated || review.candidates.length !== 1 || review.evidenceKey !== evidenceKey) throw new CollectionsError("No unique corroborated match or evidence changed. Refresh and verify the independent source.", 409);
      matchingCustomer = customerId;
      next = "RESOLVED";
    }
    const result = await tx.migrationException.updateMany({ where: { id, organizationId: access.organizationId, version: row.version, status: row.status }, data: { status: next, version: { increment: 1 }, resolution: next === "OPEN" ? null : String(action), resolutionReason: next === "OPEN" ? null : reason.trim(), resolvedByUserId: next === "OPEN" ? null : access.actor.id, resolvedAt: next === "OPEN" ? null : new Date() } });
    if (result.count !== 1) throw new CollectionsError("Exception changed. Refresh and review again.", 409);
    await audit(tx, access, row.id, "MIGRATION_EXCEPTION_REVIEWED", reason.trim(), { status: row.status, version: row.version }, { status: next, action: String(action), customerId: matchingCustomer, version: row.version + 1 });
    return { status: next };
  }, { isolationLevel: "Serializable", timeout: 60_000 }).catch(error => {
    if (error && typeof error === "object" && "code" in error && error.code === "P2034") throw new CollectionsError("Evidence changed during review. Refresh and try again.", 409);
    throw error;
  });
}
