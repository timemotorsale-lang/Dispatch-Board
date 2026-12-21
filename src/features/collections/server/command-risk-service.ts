import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { collectionsAccess } from "./access";
import { visibilityWhere } from "./account-service";
import { chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { observedVintages } from "../domain/command-history";
import { loadRecordedRecoveryTrend } from "./command-history-service";
import { buildCommandRisk, recentRiskMonths, selectRiskRuns, type RiskRun } from "../domain/command-risk";

/** Historical source only, no mutable daily account balance or independent shadow ledger blended in. */
export async function getCommandRisk(actor: AuthenticatedUser | null) {
  const today = chicagoToday();
  return prisma.$transaction(async tx => {
    const access = await collectionsAccess(actor, "VIEW_DASHBOARD", tx);
    const visibility = await visibilityWhere(access, tx);
    const organizationId = access.organizationId;
    const first = `${recentRiskMonths(today)[0]}-01`;
    const manager = access.role === "ADMIN";
    const reportWhere: Prisma.CollectionsImportRunWhereInput = {
      organizationId, profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", status: "COMMITTED",
      committedAt: { not: null }, errorCount: 0, asOfDate: { gte: dateOnly(first), lte: dateOnly(today) }
    };
    const imported = await tx.collectionsImportRun.findMany({ where: reportWhere,
      select: { id: true, asOfDate: true, committedAt: true, totalRows: true, totalBalanceCents: true, missingCount: true },
      orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }] });
    const runs: RiskRun[] = imported.map(r => ({ id: r.id, asOf: toYmd(r.asOfDate)!, committedAt: r.committedAt!.toISOString(),
      sourceRows: manager ? r.totalRows : null, omittedAccounts: manager ? r.missingCount : null }));
    const runIds = selectRiskRuns(runs, today).flatMap(p => p.run ? [p.run.id] : []);
    // Verify report-level row count, calendar date, and total even for scoped collectors.
    // Their response receives only the completeness result, not company-wide amounts/counts.
    const totals = runIds.length ? await tx.collectionAccountSnapshot.groupBy({
      by: ["importRunId", "asOfDate"], where: { organizationId, importRunId: { in: runIds }, importRun: reportWhere, account: { organizationId } },
      _count: { _all: true }, _sum: { totalBalanceCents: true }
    }) : [];
    for (const report of imported.filter(r => runIds.includes(r.id))) {
      const groups = totals.filter(g => g.importRunId === report.id);
      const source = runs.find(r => r.id === report.id)!;
      source.sourceComplete = groups.length === 1 && report.totalRows > 0 && groups[0].asOfDate.getTime() === report.asOfDate.getTime() && groups[0]._count._all === report.totalRows && groups[0]._sum.totalBalanceCents === report.totalBalanceCents;
    }
    const evidence = runIds.length ? await tx.collectionAccountSnapshot.findMany({
      where: { organizationId, importRunId: { in: runIds }, importRun: reportWhere, account: { organizationId, ...visibility } },
      select: { importRunId: true, accountId: true, daysPastDue: true, totalBalanceCents: true, amountDueCents: true,
        account: { select: { buyerNameRaw: true, dealNumber: true, closedStatus: true, closedAt: true, closedByUserId: true, contractDate: true, lastImportRunId: true } } }
      }) : [];
    const snapshots = evidence.map(s => ({ runId: s.importRunId, accountId: s.accountId, accountLabel: s.account.buyerNameRaw, accountRef: s.account.dealNumber,
      contractDate: toYmd(s.account.contractDate), lastImportRunId: s.account.lastImportRunId,
      daysPastDue: s.daysPastDue, totalBalanceCents: s.totalBalanceCents, amountDueCents: s.amountDueCents,
      confirmedClosedOn: s.account.closedAt && s.account.closedByUserId && (s.account.closedStatus === "CLOSED" || s.account.closedStatus === "PAID_OFF") ? chicagoToday(s.account.closedAt) : null }));
    const risk = buildCommandRisk(runs, snapshots, today);
    const history = { vintage: observedVintages(risk, snapshots), recovery: manager ? await loadRecordedRecoveryTrend(tx, organizationId, today) : null };
    return { ...risk, history, scope: manager ? "All imported accounts" : "Accounts visible to you today", canImport: manager };
  }, { isolationLevel: "RepeatableRead" });
}
