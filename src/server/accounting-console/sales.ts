import { Prisma } from "@prisma/client";
import { businessDate } from "@/lib/money-resources";
import { dealGroup } from "@/lib/deal-dashboard";
import { financialEntry, record, summarizeDealFinancials, type DealFinancialEntry } from "@/lib/deal-dashboard-enterprise";
import { SALES_DOCUMENT_PATHWAYS } from "@/lib/sales-document-pathways";
import { prisma } from "@/server/db/client";
import { SalesDocumentsError } from "@/server/sales-documents/domain";
import { resolveSoldPaperworkPacket } from "@/server/sales-documents/sold-paperwork-packet";
import { AccountingError, type AccountingAccess } from "./policy";

const pathways = Object.keys(SALES_DOCUMENT_PATHWAYS).filter(key => ["SALES", "LEASING"].includes(dealGroup(key)));
const cap = 100;
export async function readSales(access: AccountingAccess, params: URLSearchParams) {
  let from: string, to: string;
  try { from = businessDate(params.get("from") ?? ""); to = businessDate(params.get("to") ?? ""); }
  catch { throw new AccountingError("Choose a valid start and end date."); }
  if (from > to) throw new AccountingError("Choose an end date on or after the start date.");
  const org = access.organizationId;
  const view = params.get("view");
  const showDeals = view !== "sales-payments";
  const showActivity = view !== "sales-balances" && view !== "sales-funding";
  const [sales, events, deposits] = await Promise.all([
    showDeals ? prisma.$queryRaw<Array<{ id: string; dealNumber: number; customerName: string; customerId: string | null; vehicleReference: string; pathway: string; date: string | null; snapshot: unknown }>>(Prisma.sql`
      SELECT d."id", d."dealNumber", d."customerName", d."customerId", d."vehicleReference", d."pathway", sold.day AS date, d."snapshot"
      FROM "DealDeskDraft" d
      LEFT JOIN LATERAL (
        SELECT CASE WHEN stamp ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
           THEN to_char(stamp::timestamptz AT TIME ZONE 'America/Chicago','YYYY-MM-DD') END AS day
        FROM (
          SELECT COALESCE(NULLIF(e.val->>'effectiveAt',''), e.val->>'at') AS stamp
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d."statusHistory") = 'array' THEN d."statusHistory" ELSE '[]'::jsonb END)
            WITH ORDINALITY e(val,n)
          WHERE e.val->>'to' = 'SOLD' AND e.val->>'from' IS DISTINCT FROM 'SOLD' ORDER BY e.n LIMIT 1
        ) first_sale
      ) sold ON true

      WHERE d."organizationId" = ${org} AND d."status" = 'SOLD' AND d."pathway" IN (${Prisma.join(pathways)})
        AND (sold.day BETWEEN ${from} AND ${to} OR (sold.day IS NULL AND d."createdAt" < (${to}::date + 1)::timestamp))
      ORDER BY sold.day DESC NULLS LAST, d."id" LIMIT ${cap + 1}
    `) : Promise.resolve([]),
    showActivity ? prisma.$queryRaw<Array<{ id: string; metadata: unknown; occurredAt: Date; jacketId: string; dealNumber: string; customerName: string }>>(Prisma.sql`
      SELECT e."id", e."metadata", e."occurredAt", j."id" AS "jacketId", j."dealNumber", j."customerName"
      FROM "DocumentLibraryAuditEvent" e JOIN "SalesDocumentJacket" j ON j."packetId" = e."packetId" AND j."organizationId" = e."organizationId"
      WHERE e."organizationId" = ${org} AND j."pathway" IN (${Prisma.join(pathways)}) AND e."action" = 'DEAL_FINANCIAL_RECORDED'
        AND e."metadata"->>'kind' IN ('PAYMENT','REFUND','REVERSAL')
        AND e."metadata"->>'businessDate' BETWEEN ${from} AND ${to}
      ORDER BY e."metadata"->>'businessDate' DESC, e."occurredAt" DESC, e."id" LIMIT ${cap + 1}
    `) : Promise.resolve([]),
    showActivity ? prisma.$queryRaw<Array<{ id: string; customerName: string; customerId: string; cents: number; date: string; kind: string }>>(Prisma.sql`
      SELECT * FROM (
        SELECT d."id", d."customerName", d."customerId", d."amountCents" AS cents,
          to_char(t.at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Chicago','YYYY-MM-DD') AS date, t.kind
        FROM "CustomerSalesDeposit" d CROSS JOIN LATERAL (VALUES(d."receivedAt",'DEPOSIT'),(d."refundedAt",'DEPOSIT_REFUND')) t(at,kind)
        WHERE d."organizationId" = ${org} AND t.at IS NOT NULL
      ) receipts WHERE date BETWEEN ${from} AND ${to}
      ORDER BY date DESC, "id", kind LIMIT ${cap + 1}
    `) : Promise.resolve([]),
  ]);
  const scopedSales = sales.slice(0, cap);
  const linked: Array<{ jacketId: string | null; packetId: string | null; packetConflict: boolean }> = [];
  for (let start = 0; start < scopedSales.length; start += 10) {
    linked.push(...await Promise.all(scopedSales.slice(start, start + 10).map(async sale => {
      try {
        const packet = await resolveSoldPaperworkPacket(prisma, org, sale);
        return { jacketId: packet?.id ?? null, packetId: packet?.packetId ?? null, packetConflict: false };
      } catch (error) {
        if (!(error instanceof SalesDocumentsError)) throw error;
        return { jacketId: null, packetId: null, packetConflict: true };
      }
    })));
  }
  const packetIds = [...new Set(linked.flatMap(item => item.packetId ? [item.packetId] : []))];
  const audit = await prisma.documentLibraryAuditEvent.findMany({
    where: { organizationId: org, packetId: { in: packetIds }, action: { in: ["DEAL_FINANCIAL_RECORDED", "DEAL_MILESTONE_RECORDED"] } },
    select: { id: true, packetId: true, action: true, metadata: true, occurredAt: true },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
  });
  const byPacket = new Map<string, typeof audit>();
  for (const row of audit) if (row.packetId) {
    const list = byPacket.get(row.packetId);
    if (list) list.push(row); else byPacket.set(row.packetId, [row]);
  }
  const chicago = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" });
  const deals = scopedSales.map((sale, i) => {
    const { packetId, jacketId, packetConflict } = linked[i];
    const rows = packetId ? byPacket.get(packetId) ?? [] : [];
    const entries = rows.flatMap(row => {
      const entry = row.action === "DEAL_FINANCIAL_RECORDED" ? financialEntry(row.id, row.metadata, row.occurredAt.toISOString()) : null;
      return entry && entry.businessDate <= to ? [entry] : [];
    });
    const funding = rows.filter(row => row.action === "DEAL_MILESTONE_RECORDED" && record(row.metadata).dimension === "FUNDING"
      && chicago.format(row.occurredAt) <= to).at(-1);
    const state = record(funding?.metadata).state;
    return { id: sale.id, dealNumber: sale.dealNumber, customerName: sale.customerName, vehicleReference: sale.vehicleReference,
      pathway: sale.pathway, date: sale.date, jacketId, packetConflict,
      hasPaymentActivity: entries.some(entry => entry.kind !== "AGREED_AMOUNT"), balances: summarizeDealFinancials(entries), funding: state === "VERIFIED" || state === "NOT_REQUIRED" ? state : "PENDING" };
  });
  const activity = events.slice(0, cap).flatMap(row => {
    const event: DealFinancialEntry | null = financialEntry(row.id, row.metadata, row.occurredAt.toISOString());
    return event ? [{ id: row.id, date: event.businessDate, cents: event.amountCents, kind: event.kind, jacketId: row.jacketId, dealNumber: row.dealNumber, customerName: row.customerName }] : [];
  });
  return { deals, activity, deposits: deposits.slice(0, cap), moreDeals: sales.length > cap, moreActivity: events.length > cap || deposits.length > cap };
}
