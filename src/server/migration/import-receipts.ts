/** Read-only adapters over the existing authoritative import and batch audit records. */
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { collectionsAccess } from "@/features/collections/server/access";
import { CollectionsError } from "@/features/collections/config/permissions";
import { DEALERCENTER_ACTIVE_ACCOUNTS } from "@/features/collections/import/profiles";
import { SUPPLEMENTAL_PROFILE } from "@/features/collections/import/supplemental";
import { DirectoryImportError, resolveCustomerDirectoryImportScope } from "@/server/crm-next/customer-directory-import";
import { count, object, receiptCounts, recoverImport, normalizeReceiptDate, type MigrationReceipt, type ReceiptEvidence, type ImportRecovery } from "./receipt-domain";

export type { MigrationReceipt, ImportRecovery } from "./receipt-domain";
const financialKey = DEALERCENTER_ACTIVE_ACCOUNTS.key;
const profiles = [financialKey, SUPPLEMENTAL_PROFILE];
const MAX_RECENT = 100;
const collectionsSelect = { id: true, organizationId: true, profileKey: true, fileHash: true, fileName: true, status: true, asOfDate: true, createdAt: true, committedAt: true, totalRows: true, createdCount: true, updatedCount: true, unchangedCount: true, needsReviewCount: true, errorCount: true, missingCount: true, totalBalanceCents: true, summary: true } as const;
const crmSelect = { id: true, organizationId: true, subjectId: true, occurredAt: true, createdAt: true, newValue: true, metadata: true } as const;
const crmWhere = { domain: "UNIFIED_CRM", subjectType: "CUSTOMER_DIRECTORY_IMPORT", eventType: "CRM_CUSTOMER_DIRECTORY_IMPORTED" } as const;
type CollectionRecord = Awaited<ReturnType<typeof readCollectionRecords>>[number];
type CrmRecord = Awaited<ReturnType<typeof readCrmRecords>>[number];

async function readCollectionRecords(organizationId: string, hashes?: string[]) {
  return prisma.collectionsImportRun.findMany({ where: { organizationId, profileKey: { in: profiles }, ...(hashes ? { fileHash: { in: hashes }, status: "COMMITTED" as const } : {}) }, select: collectionsSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...(!hashes ? { take: MAX_RECENT } : {}) });
}
async function readCrmRecords(organizationId: string, hashes?: string[]) {
  return prisma.enterpriseAuditEvent.findMany({ where: { organizationId, ...crmWhere, ...(hashes ? { subjectId: { in: hashes } } : {}) }, select: crmSelect, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], ...(!hashes ? { take: MAX_RECENT } : {}) });
}
function fromCollections(r: CollectionRecord): ReceiptEvidence {
  const summary = object(r.summary);
  const supplemental = r.profileKey === SUPPLEMENTAL_PROFILE;
  const isFailed = r.status === "FAILED";
  return {
    id: r.id, organizationId: r.organizationId, fileHash: r.fileHash, fileName: r.fileName, destination: supplemental ? "SUPPLEMENTARY" : "FINANCIAL",
    status: r.status, reportDate: isFailed ? null : r.asOfDate.toISOString().slice(0, 10), createdAt: r.createdAt.toISOString(), committedAt: r.committedAt?.toISOString() ?? null,
    counts: supplemental ? receiptCounts({ total: count(summary.total) ?? count(r.totalRows), matched: count(summary.matched), historical: count(summary.historical), review: count(summary.review), errors: count(r.errorCount) }) : receiptCounts({ total: count(r.totalRows), created: isFailed ? null : count(r.createdCount), updated: isFailed ? null : count(r.updatedCount), unchanged: isFailed ? null : count(r.unchangedCount), review: isFailed ? null : count(r.needsReviewCount), errors: count(r.errorCount), missing: isFailed ? null : count(r.missingCount) }),
    totalBalanceCents: supplemental || isFailed ? null : r.totalBalanceCents, recovery: null
  };
}
function fromCrm(r: CrmRecord): ReceiptEvidence {
  const summary = object(r.newValue), metadata = object(r.metadata);
  return {
    id: r.id, organizationId: r.organizationId, fileHash: r.subjectId, destination: "CRM", status: "COMMITTED", fileName: typeof metadata.fileName === "string" ? metadata.fileName : "Customer directory",
    reportDate: normalizeReceiptDate(metadata.reportDate), createdAt: r.createdAt.toISOString(), committedAt: r.occurredAt.toISOString(),
    counts: receiptCounts({ total: count(summary.total), created: count(summary.new), existing: count(summary.existing), review: count(summary.review) }), totalBalanceCents: null, recovery: null
  };
}
function publicReceipt(r: ReceiptEvidence): MigrationReceipt {
  return { id: r.id, destination: r.destination, fileName: r.fileName, reportDate: r.reportDate, createdAt: r.createdAt, committedAt: r.committedAt, status: r.status, counts: r.counts, totalBalanceCents: r.totalBalanceCents, recovery: r.recovery };
}
async function optionalCrmScope(actor: AuthenticatedUser | null) {
  try { return await resolveCustomerDirectoryImportScope(actor); } catch (error) { if (error instanceof DirectoryImportError && [401, 403].includes(error.status)) return null; throw error; }
}
async function optionalCollectionsScope(actor: AuthenticatedUser | null) {
  try { return await collectionsAccess(actor, "IMPORT"); } catch (error) { if (error instanceof CollectionsError && [401, 403, 404].includes(error.status)) return null; throw error; }
}

/** Exact-file evidence is obtained separately from the recent list so archival age cannot hide recovery. */
export async function listCollectionsImportRecovery(actor: AuthenticatedUser | null, attempts: Array<{ id: string; fileHash: string; status: string; createdAt: Date }>, expectedOrganizationId: string): Promise<Map<string, ImportRecovery>> {
  const { organizationId } = await collectionsAccess(actor, "IMPORT");
  if (organizationId !== expectedOrganizationId) throw new CollectionsError("Company assignment changed. Reload the migration workspace.", 409);
  const failures = attempts.filter(r => r.status === "FAILED" && /^[a-f0-9]{64}$/i.test(r.fileHash));
  if (!failures.length) return new Map();
  const hashes = [...new Set(failures.map(r => r.fileHash))];
  const crmScope = await optionalCrmScope(actor);
  const candidates = await Promise.all([readCollectionRecords(organizationId, hashes), crmScope?.organizationId === organizationId ? readCrmRecords(organizationId, hashes) : Promise.resolve([])]);
  const receipts = [...candidates[0].map(fromCollections), ...candidates[1].map(fromCrm)];
  const recovery = new Map<string, ImportRecovery>();
  for (const a of failures) {
    const match = recoverImport({ ...a, organizationId, createdAt: a.createdAt.toISOString(), destination: "FINANCIAL", fileName: "", reportDate: null, committedAt: null, counts: receiptCounts({}), totalBalanceCents: null, recovery: null }, receipts);
    if (match) recovery.set(a.id, match);
  }
  return recovery;
}

export async function listCrmDirectoryReceipts(actor: AuthenticatedUser | null, receiptId?: string): Promise<MigrationReceipt[]> {
  const { organizationId } = await resolveCustomerDirectoryImportScope(actor);
  const recent = await readCrmRecords(organizationId);
  // A link to an older persisted receipt still works beyond the recent history window.
  if (receiptId && receiptId.length <= 100 && !recent.some(r => r.id === receiptId)) {
    const saved = await prisma.enterpriseAuditEvent.findFirst({ where: { ...crmWhere, organizationId, id: receiptId }, select: crmSelect });
    if (saved) recent.unshift(saved);
  }
  return recent.map(fromCrm).map(publicReceipt);
}

export async function resolveMigrationReceiptScope(actor: AuthenticatedUser | null): Promise<{ collections: boolean; crm: boolean }> {
  const [collections, crm] = await Promise.all([optionalCollectionsScope(actor), optionalCrmScope(actor)]);
  return { collections: Boolean(collections), crm: Boolean(crm) };
}

/** Workspace listing uses only the domains this actor can already administer. Counts represent recent receipts, not all-time totals. */
export async function listMigrationReceipts(actor: AuthenticatedUser | null, expectedOrganizationId?: string): Promise<MigrationReceipt[]> {
  const [collections, crm] = await Promise.all([optionalCollectionsScope(actor), optionalCrmScope(actor)]);
  if (!collections && !crm) throw new CollectionsError("Import management access is required.", 403);
  const company = expectedOrganizationId ?? collections?.organizationId ?? crm?.organizationId;
  if ([collections, crm].some(scope => scope && scope.organizationId !== company)) throw new CollectionsError("Company assignment changed. Reload the migration workspace.", 409);
  const [collectionRows, crmRows] = await Promise.all([collections ? readCollectionRecords(collections.organizationId) : Promise.resolve([]), crm ? readCrmRecords(crm.organizationId) : Promise.resolve([])]);
  const recovery = collections && collectionRows.length ? await listCollectionsImportRecovery(actor, collectionRows, collections.organizationId) : new Map<string, ImportRecovery>();
  return [...collectionRows.map(fromCollections).map(r => ({ ...r, recovery: recovery.get(r.id) ?? null })), ...crmRows.map(fromCrm)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicReceipt);
}
