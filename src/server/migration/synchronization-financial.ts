import type { AuthenticatedUser } from "@/server/auth/store";
import { getCutoverReadiness } from "@/features/collections/server/cutover-readiness";
import { prisma } from "@/server/db/client";
import { collectionsAccess } from "@/features/collections/server/access";
import { CollectionsError } from "@/features/collections/config/permissions";

type Readiness = Awaited<ReturnType<typeof getCutoverReadiness>>;
type ReadinessSummaryInput = Pick<Readiness, "today" | "systemOfRecord" | "standalonePending" | "locked"> & {
  topics: Pick<Readiness["topics"][number], "key" | "label" | "owner" | "status">[];
  reconciliation: Pick<Readiness["reconciliation"], "asOfDate" | "fresh" | "counts"> & {
    gate: Pick<Readiness["reconciliation"]["gate"], "daysCovered" | "daysNeeded" | "unexplainedAccounts" | "missingProvenance" | "met">;
  };
};

export type SynchronizationFinancialBlocker = {
  code: "REPORT_MISSING" | "REPORT_STALE" | "PORTFOLIO_EMPTY" | "DIFFERENCES" | "MISSING_CONTRACT_OR_REPORT" | "MISSING_PROVENANCE" | "UNEXPLAINED_ACCOUNTS" | "HISTORICAL_COVERAGE" | "INCOMPLETE_RECONCILIATION" | "POLICY_EVIDENCE" | "STANDALONE_OPENINGS";
  label: string;
  href: string;
};

/** Read-only dashboard projection. These checks cover reconciliation and policy evidence only;
 * the existing full cutover packet and release lock remain authoritative. */
export type SynchronizationFinancialSummary = {
  asOfDate: string | null;
  today: string;
  fresh: boolean;
  systemOfRecord: Readiness["systemOfRecord"];
  counts: Readiness["reconciliation"]["counts"];
  matchRatePercent: number | null;
  missingProvenance: number;
  unexplainedAccounts: number;
  daysCovered: number;
  daysNeeded: number;
  standalonePending: number;
  topics: ReadinessSummaryInput["topics"];
  reconciliationGateMet: boolean;
  evidenceReady: boolean;
  cutoverLocked: true;
  blockers: SynchronizationFinancialBlocker[];
};

export function summarizeSynchronizationFinancial(data: ReadinessSummaryInput): SynchronizationFinancialSummary {
  const { reconciliation, standalonePending } = data;
  const { asOfDate, fresh, counts, gate } = reconciliation;
  const { missingProvenance, unexplainedAccounts, daysCovered, daysNeeded } = gate;
  const blockers: SynchronizationFinancialBlocker[] = [];
  const block = (code: SynchronizationFinancialBlocker["code"], label: string, href: string) => blockers.push({ code, label, href });

  if (!asOfDate) block("REPORT_MISSING", "No committed financial source report.", "/collections/import");
  else if (!fresh) block("REPORT_STALE", "Latest financial report is not fresh under the existing reconciliation policy.", "/collections/import");
  if (!counts.all) block("PORTFOLIO_EMPTY", "No active imported accounts available to reconcile; an empty comparison is not a pass.", "/collections/reconciliation");
  if (counts.different) block("DIFFERENCES", `${counts.different} accounts have comparison discrepancies or warnings.`, "/collections/reconciliation");
  // The authoritative reconciliation service counts NO_CONTRACT and NO_IMPORT together.
  if (counts.noContract) block("MISSING_CONTRACT_OR_REPORT", `${counts.noContract} accounts lack a servicing contract or source report evidence.`, "/collections/reconciliation?filter=NO_CONTRACT");
  if (missingProvenance) block("MISSING_PROVENANCE", `${missingProvenance} accounts lack verified transaction provenance.`, "/collections/reconciliation?filter=MISSING_PROVENANCE");
  if (unexplainedAccounts) block("UNEXPLAINED_ACCOUNTS", `${unexplainedAccounts} accounts are not reconciliation-ready. Counts may overlap the other blockers.`, "/collections/reconciliation");
  if (!daysNeeded || daysCovered !== daysNeeded) block("HISTORICAL_COVERAGE", `Only ${daysCovered} of ${daysNeeded} required reconciliation days are verified.`, "/collections/cutover-readiness");
  if (!gate.met && !blockers.length) block("INCOMPLETE_RECONCILIATION", "The authoritative reconciliation gate has unmet completeness requirements. Review the report and reconciliation evidence.", "/collections/cutover-readiness");

  const topics = data.topics.map(({ key, label, owner, status }) => ({ key, label, owner, status }));
  const recorded = topics.filter(t => t.status === "RECORDED").length;
  if (!topics.length || recorded !== topics.length) block("POLICY_EVIDENCE", `Policy evidence recorded for ${recorded} of ${topics.length} required topics.`, "/collections/cutover-readiness");
  if (standalonePending) block("STANDALONE_OPENINGS", `${standalonePending} open standalone contract openings require separate review.`, "/collections/openings");

  return {
    asOfDate, today: data.today, fresh, systemOfRecord: data.systemOfRecord, counts: { ...counts },
    matchRatePercent: counts.all ? Math.round((counts.matched / counts.all) * 1000) / 10 : null,
    missingProvenance, unexplainedAccounts, daysCovered, daysNeeded, standalonePending, topics,
    reconciliationGateMet: gate.met,
    evidenceReady: gate.met && blockers.length === 0,
    cutoverLocked: data.locked,
    blockers
  };
}

/** The existing service enforces organization scope and APPROVE_MONEY access and
 * performs the authoritative replay. Do not run a second replay or write findings here. */
export async function getSynchronizationFinancial(actor: AuthenticatedUser | null, expectedOrganizationId?: string): Promise<SynchronizationFinancialSummary> {
  if (!expectedOrganizationId) return summarizeSynchronizationFinancial(await getCutoverReadiness(actor));
  // Bind finance and its internal reconciliation reads to one consistent company snapshot.
  return prisma.$transaction(async tx => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", tx);
    if (access.organizationId !== expectedOrganizationId) throw new CollectionsError("Company assignment changed. Reload the migration workspace.", 409);
    return summarizeSynchronizationFinancial(await getCutoverReadiness(actor, tx));
  }, { isolationLevel: "RepeatableRead", timeout: 120_000 });
}
