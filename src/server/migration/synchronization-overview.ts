import type { AuthenticatedUser } from "@/server/auth/store";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { hasCollectionsPermission } from "@/features/collections/config/permissions";
import { listMigrationReceipts } from "./import-receipts";
import { migrationJobScope } from "./import-jobs";
import { JOB_MAX_ATTEMPTS, JOB_PAYLOAD_TTL_MS } from "./import-job-domain";
import type { ImportDestination } from "./receipt-domain";
import { summarizeSynchronizationSources, summarizeSynchronizationBacklog } from "./synchronization-domain";

/** Read-only operational overview. Authorize a single company before reading any aggregate. */
export async function getSynchronizationOverview(actor: AuthenticatedUser | null, clock = new Date()) {
  const authorized = await migrationJobScope(actor);
  const scope = { collections: authorized.profiles.includes("SUPPLEMENTARY"), crm: authorized.profiles.includes("CRM_DIRECTORY") };
  const destinations: ImportDestination[] = [...(scope.collections ? ["FINANCIAL", "SUPPLEMENTARY"] as const : []), ...(scope.crm ? ["CRM"] as const : [])];
  const exceptionWhere = { organizationId: authorized.organizationId, sourceType: { in: destinations } };
  const jobWhere = { organizationId: authorized.organizationId, profileKey: { in: authorized.profiles } };
  const expiredBefore = new Date(clock.getTime() - JOB_PAYLOAD_TTL_MS);
  const [receipts, exceptions, jobs, expiredPendingPayloads, recoverableFailures] = await Promise.all([
    listMigrationReceipts(actor, authorized.organizationId),
    prisma.migrationException.groupBy({ by: ["status"], where: exceptionWhere, _count: { _all: true } }),
    prisma.migrationImportJob.groupBy({ by: ["status"], where: jobWhere, _count: { _all: true } }),
    prisma.migrationImportJob.count({ where: { ...jobWhere, status: { in: ["QUEUED", "RUNNING", "FAILED"] }, payload: { not: Prisma.DbNull }, stagedAt: { lte: expiredBefore } } }),
    prisma.migrationImportJob.count({ where: { ...jobWhere, status: "FAILED", failureCode: "TRANSIENT", payload: { not: Prisma.DbNull }, attempts: { lt: JOB_MAX_ATTEMPTS }, stagedAt: { gt: expiredBefore } } }),
  ]);
  // Independent receipt authorization is still applied; exclude any inaccessible destination.
  const authorizedReceipts = receipts.filter(r => destinations.includes(r.destination));
  return { organizationId: authorized.organizationId, scope, approveMoney: scope.collections && hasCollectionsPermission(actor, "APPROVE_MONEY"),
    receipts: authorizedReceipts, sources: summarizeSynchronizationSources(destinations, authorizedReceipts),
    backlog: summarizeSynchronizationBacklog(exceptions.map(e => ({ status: e.status, count: e._count._all })), jobs.map(j => ({ status: j.status, count: j._count._all })), expiredPendingPayloads, recoverableFailures),
    checkedAt: clock.toISOString() };
}
