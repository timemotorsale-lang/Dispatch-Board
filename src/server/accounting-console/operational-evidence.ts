import { Prisma } from "@prisma/client";
import { dealGroup } from "@/lib/deal-dashboard";
import { businessDate } from "@/lib/money-resources";
import { SALES_DOCUMENT_PATHWAYS } from "@/lib/sales-document-pathways";
import { prisma } from "@/server/db/client";

export type OperationalEvidence = {
  id: string;
  kind: "SALE" | "VENDOR_BILL" | "VENDOR_SETTLEMENT";
  date: string;
  label: string;
  reference: string;
  cents: number | null;
  pathway?: string;
  href?: string;
};

const limitPerKind = 100;
const salePathways = Object.keys(SALES_DOCUMENT_PATHWAYS).filter(pathway => dealGroup(pathway) === "SALES");
const settlementLabels = {
  PAYMENT: "Recorded vendor payment",
  RECEIPT: "Recorded vendor receipt",
  CREDIT: "Vendor credit (non-cash)",
  OFFSET: "Recorded vendor offset (non-cash)",
  REVERSAL: "Vendor settlement reversal (not a bank refund)",
};

const dateOnly = (date: Date) => date.toISOString().slice(0, 10);
const vendorHref = (id: string) => `/customers/vendors/${encodeURIComponent(id)}`;
const recordedCents = (value: number) => Number.isSafeInteger(value) && value >= 0 ? value : null;

function readSoldDeals(organizationId: string, from: string, to: string) {
  // Match the workflow's first recorded SOLD transition, not subsequent edits or paperwork.
  // Project only its business date, not the actor, reason, or other status history.
  return prisma.$queryRaw<Array<{ id: string; dealNumber: number; pathway: string; date: string }>>(Prisma.sql`
    SELECT d."id", d."dealNumber", d."pathway", to_char(sold."day", 'YYYY-MM-DD') AS "date"
    FROM "DealDeskDraft" d
    CROSS JOIN LATERAL (
      SELECT COALESCE(NULLIF(event.value->>'effectiveAt', ''), event.value->>'at') AS "timestamp"
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(d."statusHistory") = 'array' THEN d."statusHistory" ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS event(value, position)
      WHERE event.value->>'to' = 'SOLD' AND event.value->>'from' IS DISTINCT FROM 'SOLD'
      ORDER BY event.position
      LIMIT 1
    ) transition
    CROSS JOIN LATERAL (
      SELECT CASE
        WHEN transition."timestamp" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
        THEN (transition."timestamp"::timestamptz AT TIME ZONE 'America/Chicago')::date
      END AS "day"
    ) sold
    WHERE d."organizationId" = ${organizationId} AND d."status" = 'SOLD'
      AND d."pathway" IN (${Prisma.join(salePathways)})
      AND sold."day" BETWEEN ${from}::date AND ${to}::date
    ORDER BY sold."day" DESC, d."id" ASC
    LIMIT ${limitPerKind}
  `);
}

/** Operational references only. Amounts are source magnitudes, not ledger entries or net balances. */
export async function readOperationalEvidence(organizationId: string, from: string, to: string): Promise<OperationalEvidence[]> {
  if (!organizationId.trim()) throw new Error("An organization is required to read operational evidence.");
  const start = businessDate(from);
  const end = businessDate(to);
  if (start > end) throw new Error("The evidence start date must be on or before the end date.");
  // Prisma represents the vendor's PostgreSQL DATE columns as UTC midnight, not Chicago instants.
  const range = { gte: new Date(`${start}T00:00:00.000Z`), lte: new Date(`${end}T00:00:00.000Z`) };
  const [deals, bills, settlements] = await Promise.all([
    readSoldDeals(organizationId, start, end),
    prisma.vendorBillingDocument.findMany({
      where: {
        organizationId,
        issueDate: range,
        status: { in: ["POSTED", "DISPUTED"] },
        direction: { in: ["PAYABLE", "RECEIVABLE"] },
        kind: { in: ["INVOICE", "OPENING_BALANCE"] },
      },
      select: {
        id: true, vendorId: true, kind: true, direction: true, number: true, issueDate: true,
        status: true, amountCents: true, vendor: { select: { name: true } },
      },
      orderBy: [{ issueDate: "desc" }, { id: "asc" }],
      take: limitPerKind,
    }),
    prisma.vendorBillingSettlement.findMany({
      where: { organizationId, date: range, kind: { in: Object.keys(settlementLabels) } },
      select: {
        id: true, vendorId: true, kind: true, date: true, reference: true, amountCents: true,
        reconciledAt: true, vendor: { select: { name: true } },
      },
      orderBy: [{ date: "desc" }, { id: "asc" }],
      take: limitPerKind,
    }),
  ]);

  const evidence: OperationalEvidence[] = [
    ...deals.map(deal => ({
      id: `SALE:${deal.id}`,
      kind: "SALE" as const,
      date: deal.date,
      label: "SOLD · sale status does not verify money received",
      reference: `Deal #${deal.dealNumber}`,
      cents: null,
      pathway: deal.pathway,
      href: `/crm-next/deals/start?draftId=${encodeURIComponent(deal.id)}`,
    })),
    ...bills.map(bill => {
      const direction = bill.direction === "PAYABLE" ? "Payable" : "Receivable";
      const document = bill.kind === "OPENING_BALANCE" ? "opening balance" : "invoice";
      const status = bill.status === "DISPUTED" ? "disputed" : "posted";
      return {
        id: `VENDOR_BILL:${bill.id}`,
        kind: "VENDOR_BILL" as const,
        date: dateOnly(bill.issueDate),
        label: `${bill.vendor.name} · ${direction} ${document} (${status})`,
        reference: bill.number,
        cents: recordedCents(bill.amountCents),
        href: vendorHref(bill.vendorId),
      };
    }),
    ...settlements.map(settlement => {
      const label = settlementLabels[settlement.kind as keyof typeof settlementLabels];
      const cash = settlement.kind === "PAYMENT" || settlement.kind === "RECEIPT";
      const bankStatus = cash ? (settlement.reconciledAt ? " · bank reconciliation recorded" : " · not bank-reconciled") : "";
      return {
        id: `VENDOR_SETTLEMENT:${settlement.id}`,
        kind: "VENDOR_SETTLEMENT" as const,
        date: dateOnly(settlement.date),
        label: `${settlement.vendor.name} · ${label}${bankStatus}`,
        reference: settlement.reference,
        cents: recordedCents(settlement.amountCents),
        href: vendorHref(settlement.vendorId),
      };
    }),
  ];
  return evidence.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}
