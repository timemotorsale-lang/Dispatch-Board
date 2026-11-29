import type { Prisma } from "@prisma/client";
import type { ShadowCode } from "@/lib/accounting-console/shadow-journal";
import type { ShadowReportRow } from "@/lib/accounting-console/shadow-reports";

export async function readShadowTrial(tx: Prisma.TransactionClient, organizationId: string, asOf: string): Promise<ShadowReportRow[]> {
  const first = asOf.slice(0, 7) + "-01";
  const rows = await tx.$queryRaw<{ code: ShadowCode; debits: bigint; credits: bigint; periodDebits: bigint; periodCredits: bigint }[]>`
    SELECT l."code",
      COALESCE(SUM(l."cents") FILTER (WHERE l."side"='DEBIT'),0) AS debits,
      COALESCE(SUM(l."cents") FILTER (WHERE l."side"='CREDIT'),0) AS credits,
      COALESCE(SUM(l."cents") FILTER (WHERE l."side"='DEBIT' AND j."postingDate">=${first}::date),0) AS "periodDebits",
      COALESCE(SUM(l."cents") FILTER (WHERE l."side"='CREDIT' AND j."postingDate">=${first}::date),0) AS "periodCredits"
    FROM "AccountingShadowLine" l
    JOIN "AccountingShadowJournal" j ON j."organizationId"=l."organizationId" AND j."id"=l."journalId"
    WHERE j."organizationId"=${organizationId} AND j."status"='POSTED' AND j."postingDate"<=${asOf}::date
    GROUP BY l."code" ORDER BY l."code"
  `;
  return rows.map(row => ({
    code: row.code, debits: String(row.debits), credits: String(row.credits),
    periodDebits: String(row.periodDebits), periodCredits: String(row.periodCredits)
  }));
}
