import type { Prisma } from "@prisma/client";
import { chicagoToday, toYmd } from "../domain/money-dates";
import { recordedRecoveryTrend } from "../domain/command-history";

const LIMIT = 50_000;

/** Manager-only call site. Read complete available internal history (never just one
 * page) to detect duplicate repo cases and charge-off decisions across months. */
export async function loadRecordedRecoveryTrend(db: Prisma.TransactionClient, organizationId: string, today: string) {
  const [outcomes, approvals, recoveries] = await Promise.all([
    db.collectionRecoveryOutcome.findMany({ where: { organizationId, account: { organizationId } }, select: {
      id: true, accountId: true, repoCaseId: true, createdAt: true, balanceAtRepoCents: true, salePriceCents: true,
      repoCostCents: true, storageCostCents: true, auctionCostCents: true, otherCostCents: true, deficiencyCents: true
    }, take: LIMIT + 1 }),
    db.collectionChargeOff.findMany({ where: { organizationId, account: { organizationId }, status: "APPROVED" }, select: {
      id: true, accountId: true, decidedAt: true, decidedByUserId: true, amountCents: true
    }, take: LIMIT + 1 }),
    db.collectionRecoveryPayment.findMany({ where: { organizationId, chargeOff: { organizationId, status: "APPROVED", account: { organizationId } } }, select: {
      id: true, accountId: true, chargeOffId: true, receivedDate: true, amountCents: true,
      chargeOff: { select: { accountId: true, decidedAt: true, decidedByUserId: true } }
    }, take: LIMIT + 1 })
  ]);
  if ([outcomes, approvals, recoveries].some(rows => rows.length > LIMIT)) return {
    rows: [], issue: "Internal record history exceeds the worksheet's review capacity. No partial trend is displayed."
  };
  const caseIds = [...new Set(outcomes.flatMap(r => r.repoCaseId ? [r.repoCaseId] : []))];
  const cases = caseIds.length ? await db.repossessionCase.findMany({ where: { organizationId, account: { organizationId }, id: { in: caseIds } }, select: { id: true, accountId: true } }) : [];
  const caseAccounts = new Map(cases.map(r => [r.id, r.accountId]));
  const outcomeRows = outcomes.map(r => ({ id: r.id, accountId: r.accountId, repoCaseId: r.repoCaseId, repoCaseMatches: Boolean(r.repoCaseId && caseAccounts.get(r.repoCaseId) === r.accountId),
    date: chicagoToday(r.createdAt), balanceCents: r.balanceAtRepoCents, saleCents: r.salePriceCents,
    costsCents: [r.repoCostCents, r.storageCostCents, r.auctionCostCents, r.otherCostCents], deficiencyCents: r.deficiencyCents }));
  const approvalRows = approvals.map(r => ({ id: r.id, accountId: r.accountId, date: r.decidedAt ? chicagoToday(r.decidedAt) : null,
    approvedBy: r.decidedByUserId, amountCents: r.amountCents }));
  const recoveryRows = recoveries.map(r => ({ id: r.id, accountId: r.accountId, chargeOffId: r.chargeOffId,
    approvedAccountId: r.chargeOff.accountId, approvedOn: r.chargeOff.decidedAt ? chicagoToday(r.chargeOff.decidedAt) : null,
    approvedBy: r.chargeOff.decidedByUserId, date: toYmd(r.receivedDate)!, amountCents: r.amountCents }));
  const outside = outcomeRows.filter(r => r.date > today).length + approvalRows.filter(r => !r.date || r.date > today).length + recoveryRows.filter(r => r.date > today).length;
  return { rows: recordedRecoveryTrend(today, outcomeRows, approvalRows, recoveryRows),
    issue: outside ? `${outside} internal record(s) have missing or future reporting dates and are excluded; review their source records.` : null };
}
