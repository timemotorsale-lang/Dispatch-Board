import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { buildCommandCenter } from "../domain/command-center";
import { chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { loadQueueFacts, visibilityWhere } from "./account-service";
import { collectionsAccess } from "./access";

/** Read-only command center. Each financial amount comes from the committed active report. */
export async function getCommandCenter(actor: AuthenticatedUser | null) {
  const now = new Date();
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "VIEW", db);
    const visible = await visibilityWhere(access, db);
    const organizationId = access.organizationId;
    const accountScope = { organizationId, archivedAt: null, closedStatus: null, ...visible };
    const today = chicagoToday(now);
    const [facts, report, duePromises] = await Promise.all([
      loadQueueFacts(access, db, now),
      db.collectionsImportRun.findFirst({
        where: { organizationId, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" },
        orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }],
        select: { id: true, asOfDate: true, committedAt: true, errorCount: true, totalRows: true, totalBalanceCents: true }
      }),
      db.paymentPromise.findMany({
        where: { organizationId, account: accountScope, status: "OPEN", promisedDate: dateOnly(today) },
        select: { id: true, accountId: true, promisedAmountCents: true, source: true }
      })
    ]);
    // Validate report integrity for all roles. Global totals stay inside this tenant-scoped
    // server transaction; only the completeness result and authorized rows reach the caller.
    const materialized = report
      ? await db.collectionAccountSnapshot.aggregate({
        where: { organizationId, importRunId: report.id, asOfDate: report.asOfDate, account: { organizationId } },
        _count: { _all: true }, _sum: { totalBalanceCents: true }
      })
      : null;
    const validReport = report && report.committedAt !== null && report.errorCount === 0 && report.totalRows > 0 &&
      materialized !== null && materialized._count._all === report.totalRows && materialized._sum.totalBalanceCents === report.totalBalanceCents;
    const financialEvidence = await db.collectionAccount.findMany({
      where: accountScope,
      select: {
        id: true, lastImportRunId: true, missingFromImportAt: true, totalBalanceCents: true,
        snapshots: { where: { organizationId, importRunId: report?.id ?? "__no_committed_report__" },
          select: { importRunId: true, totalBalanceCents: true, amountDueCents: true, daysPastDue: true, paymentDueDate: true, paymentAmountCents: true }
        }
      }
    });
    return buildCommandCenter({
      facts, today, visibleScope: visible.assignedCollectorUserId ? "ASSIGNED" : "ALL",
      report: report ? { id: report.id, asOf: toYmd(report.asOfDate)!, valid: Boolean(validReport) } : null,
      duePromises,
      financialEvidence: financialEvidence.map(row => {
        const snapshot = row.snapshots[0];
        const valid = snapshot && row.snapshots.length === 1 && row.lastImportRunId === snapshot.importRunId &&
          !row.missingFromImportAt && row.totalBalanceCents === snapshot.totalBalanceCents;
        return {
          id: row.id, runId: valid ? snapshot.importRunId : null,
          balanceCents: valid ? snapshot.totalBalanceCents : null,
          amountDueCents: valid ? snapshot.amountDueCents : null,
          daysPastDue: valid ? snapshot.daysPastDue : null,
          dueDate: valid ? toYmd(snapshot.paymentDueDate) : null,
          paymentAmountCents: valid ? snapshot.paymentAmountCents : null
        };
      })
    });
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
}
