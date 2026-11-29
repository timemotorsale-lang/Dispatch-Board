import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { chicagoDate } from "@/lib/vendor-billing";
import { acquisitionGaps, billFilters, purchaseItems, type BillFilter, type PurchaseBill } from "@/lib/accounting-console/purchases";
import { closeMonthRange } from "@/lib/accounting-console/month-close";
import { AccountingError, type AccountingAccess } from "./policy";

const perPage = 25;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const localDay = (date: Date) => chicagoDate(date);
const day = (value: string | null) => {
  if (!value) return null;
  const parsed = new Date(value + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || iso(parsed) !== value) {
    throw new AccountingError("Choose a valid bill date.");
  }
  return value;
};
const pageNumber = (query: URLSearchParams) => {
  const page = Number(query.get("page") ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > 2000) throw new AccountingError("Choose a valid page.");
  return page;
};
const queryText = (query: URLSearchParams) => (query.get("q") ?? "").trim().slice(0, 100);

export async function findPurchaseVendors(access: AccountingAccess, query: URLSearchParams) {
  const q = queryText(query);
  return prisma.vendor.findMany({
    where: { organizationId: access.organizationId, archivedAt: null,
      ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { vendorNumber: { contains: q, mode: "insensitive" } }] } : {}) },
    orderBy: [{ name: "asc" }, { id: "asc" }], take: 20, select: { id: true, name: true, vendorNumber: true },
  });
}

export async function readPurchaseBills(access: AccountingAccess, query: URLSearchParams) {
  const page = pageNumber(query), today = chicagoDate();
  const filter = (query.get("filter") ?? "WORK") as BillFilter;
  if (!billFilters.includes(filter)) throw new AccountingError("Choose a valid bill view.");
  const q = queryText(query), vendorId = query.get("vendor")?.slice(0, 150);
  const month = query.get("month");
  const period = month ? closeMonthRange(month) : null;
  if (month && (!period || period.to > today)) throw new AccountingError("Choose a completed close month.");
  const from = day(query.get("from"));
  const to = day(query.get("to"));
  if (from && to && from > to) throw new AccountingError("Bill date From must be on or before To.");
  const asOf = period?.to ?? today;
  const issuesFrom = period?.from ?? today.slice(0, 7) + "-01";
  const reviewed = Prisma.sql`(r."status" IN ('DRAFT','DISPUTED') OR r.uncategorized OR r."missingWork")`;
  const filters = {
    WORK: Prisma.sql`(r."balance" > 0 OR r."status" = 'DRAFT' OR (r."issue" >= ${issuesFrom}::date AND ${reviewed}))`,
    REVIEW: reviewed,
    UNPAID: Prisma.sql`r."balance" > 0`,
    OVERDUE: Prisma.sql`r."balance" > 0 AND r."due" < ${asOf}::date`,
    PAID: Prisma.sql`r."status" = 'POSTED' AND r."balance" = 0`,
    ALL: Prisma.sql`TRUE`,
  };
  const workItems = purchaseItems.filter(item => item.vehicleWork).map(item => item.id);
  const rows = await prisma.$queryRaw<(Omit<PurchaseBill, "issue" | "due" | "balance"> & { issue: Date; due: Date; balance: bigint | null })[]>`
    WITH bills AS (
      SELECT d."id", d."vendorId", v."name" AS vendor, d."number", d."title", d."issueDate" AS issue, d."dueDate" AS due, d."status",
        d."amountCents" AS cents, v."archivedAt" IS NOT NULL AS "vendorArchived",
        CASE WHEN d."status" IN ('POSTED','DISPUTED') THEN d."amountCents" - COALESCE(a.applied, 0) END AS balance,
        COALESCE(a."hasSettlement", false) AS "hasSettlement", COALESCE(a.paid, false) AS paid,
        EXISTS (SELECT 1 FROM "VendorBillingLine" l WHERE l."documentId" = d."id" AND l."organizationId" = d."organizationId" AND l."purchaseAccount" IS NULL) AS uncategorized,
        EXISTS (SELECT 1 FROM "VendorBillingLine" l WHERE l."documentId" = d."id" AND l."organizationId" = d."organizationId"
           AND l."purchaseItem" IN (${Prisma.join(workItems)}) AND l."workJobId" IS NULL) AS "missingWork"
      FROM "VendorBillingDocument" d
      JOIN "Vendor" v ON v."organizationId" = d."organizationId" AND v."id" = d."vendorId"
      LEFT JOIN LATERAL (
        SELECT SUM(a."amountCents") AS applied, COUNT(*) > 0 AS "hasSettlement",
          COALESCE(SUM(a."amountCents") FILTER (WHERE s."kind" = 'PAYMENT' OR original."kind" = 'PAYMENT'), 0) > 0 AS paid
        FROM "VendorBillingAllocation" a
        JOIN "VendorBillingSettlement" s ON s."organizationId" = a."organizationId" AND s."id" = a."settlementId"
        LEFT JOIN "VendorBillingSettlement" original ON original."organizationId" = s."organizationId" AND original."id" = s."reversalOfId"
        WHERE a."organizationId" = d."organizationId" AND a."documentId" = d."id" AND a."effectiveDate" <= ${asOf}::date
      ) a ON TRUE
      WHERE d."organizationId" = ${access.organizationId} AND d."direction" = 'PAYABLE' AND d."kind" = 'INVOICE'
        AND d."status" <> 'VOID'
        ${vendorId ? Prisma.sql`AND d."vendorId" = ${vendorId}` : Prisma.empty}
        ${period ? Prisma.sql`AND d."issueDate" <= ${asOf}::date` : Prisma.empty}
        ${from ? Prisma.sql`AND d."issueDate" >= ${from}::date` : Prisma.empty}
        ${to ? Prisma.sql`AND d."issueDate" <= ${to}::date` : Prisma.empty}
        ${q ? Prisma.sql`AND (strpos(lower(v."name"),lower(${q}::text)) > 0 OR strpos(lower(d."number"),lower(${q}::text)) > 0 OR strpos(lower(d."title"),lower(${q}::text)) > 0)` : Prisma.empty}
    )
    SELECT * FROM bills r WHERE ${filters[filter]}
    ORDER BY ${filter === "WORK" || filter === "OVERDUE" || filter === "UNPAID" ? Prisma.sql`r."due" ASC,` : Prisma.empty} r."issue" DESC, r."id" DESC
    LIMIT ${perPage + 1}::int OFFSET ${(page - 1) * perPage}::int
  `;
  return { page, hasNext: rows.length > perPage && page < 2000, today, asOf, bills: rows.slice(0, perPage).map(row => ({
    ...row, issue: iso(row.issue), due: iso(row.due), balance: row.balance === null ? null : Number(row.balance),
  })) };
}

export async function readInventoryPurchases(access: AccountingAccess, query: URLSearchParams) {
  const page = pageNumber(query), q = queryText(query), organizationId = access.organizationId;
  const match: Prisma.VehicleWhereInput = q ? { OR: [
    { vin: { contains: q, mode: "insensitive" } }, { make: { contains: q, mode: "insensitive" } }, { model: { contains: q, mode: "insensitive" } },
  ] } : {};
  const month = query.get("month");
  const asOf = month ? closeMonthRange(month)?.to : undefined;
  if (month && (!asOf || asOf > chicagoDate())) throw new AccountingError("Choose a completed close month.");
  const { units, pending } = await prisma.$transaction(async tx => {
    const candidateIds = await tx.$queryRaw<{ id: string }[]>`
      SELECT u."id"
      FROM "InventoryUnit" u JOIN "Vehicle" v ON v."id" = u."vehicleId" AND v."organizationId" = u."organizationId"
      LEFT JOIN "InventoryAcquisitionCase" ac ON ac."inventoryUnitId" = u."id" AND ac."organizationId" = u."organizationId"
      LEFT JOIN LATERAL (SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE c."currency" <> 'USD' OR NULLIF(trim(c."reference"), '') IS NULL) AS gaps
        FROM "InventoryUnitCost" c WHERE c."inventoryUnitId" = u."id" AND c."organizationId" = u."organizationId"
        AND c."category" = 'ACQUISITION' AND c."status" = 'INCURRED') cost ON TRUE
      LEFT JOIN LATERAL (SELECT r."status" FROM "InventoryReceipt" r WHERE r."organizationId" = u."organizationId" AND r."inventoryUnitId" = u."id"
        ORDER BY r."updatedAt" DESC, r."id" DESC LIMIT 1) receipt ON TRUE
      LEFT JOIN LATERAL (SELECT t."status" FROM "InventoryTitleReadiness" t WHERE t."organizationId" = u."organizationId" AND t."inventoryUnitId" = u."id"
        ORDER BY t."version" DESC LIMIT 1) title ON TRUE
      WHERE u."organizationId" = ${organizationId}
      ${asOf ? Prisma.sql`AND (u."financialAcquiredAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Chicago')::date <= ${asOf}::date` : Prisma.empty}
      ${q ? Prisma.sql`AND strpos(lower(concat_ws(' ', v."vin",v."make",v."model",u."inventoryNumber")), lower(${q}::text)) > 0` : Prisma.empty}
      ORDER BY (NULLIF(trim(v."vin"), '') IS NULL OR NULLIF(trim(ac."sourceReference"), '') IS NULL OR cost.total <> 1 OR cost.gaps > 0
        OR receipt."status" IS DISTINCT FROM 'RECEIVED' OR title."status" IS DISTINCT FROM 'READY') DESC,
        u."financialAcquiredAt" DESC, u."id" DESC
      LIMIT ${perPage + 1}::int OFFSET ${(page - 1) * perPage}::int
    `;
    const rows = await tx.inventoryUnit.findMany({
      where: { organizationId, id: { in: candidateIds.map(row => row.id) } },
      select: { id: true, inventoryNumber: true, financialAcquiredAt: true, closedAt: true, ownerUser: { select: { name: true } },
        vehicle: { select: { id: true, vin: true, year: true, make: true, model: true } },
        acquisitionCase: { select: { id: true, sourceReference: true, organizationId: true } },
        costEntries: { where: { organizationId, category: "ACQUISITION", status: "INCURRED" }, select: { amountCents: true, reference: true, currency: true } },
        receipts: { where: { organizationId }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: 1, select: { status: true } },
        titleReadiness: { where: { organizationId }, orderBy: { version: "desc" }, take: 1, select: { status: true } },
      },
    });
    const byId = new Map(rows.map(row => [row.id, row]));
    return { units: candidateIds.flatMap(row => byId.get(row.id) ?? []), pending: await tx.inventoryAcquisitionCase.findMany({

      where: { organizationId, inventoryUnitId: null,
        status: { in: ["COMMITMENT_ACCEPTED", "INVENTORY_UNIT_CREATED", "HANDOFF_READY", "EXCEPTION", "REVERSAL_REVIEW"] },
        ...(q ? { OR: [{ vehicle: match }, { sourceReference: { contains: q, mode: "insensitive" } }] } : {}) },
      take: 26, orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { id: true, status: true, sourceReference: true, ownerUser: { select: { name: true } },
        vehicle: { select: { vin: true, year: true, make: true, model: true } } },
    }) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  const name = (vehicle: { year: number | null; make: string | null; model: string | null }) => [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || "Vehicle";
  return { page, asOf, hasNext: units.length > perPage && page < 2000, pendingMore: pending.length > perPage,
    pending: pending.slice(0, perPage).map(row => ({ id: row.id, status: row.status, source: row.sourceReference, owner: row.ownerUser.name,
      vehicle: name(row.vehicle), vin: row.vehicle.vin })),
    units: units.slice(0, perPage).map(unit => {
      const source = unit.acquisitionCase?.organizationId === organizationId ? unit.acquisitionCase : null;
      const issues = acquisitionGaps({ hasSource: Boolean(source?.sourceReference?.trim()), actualCosts: unit.costEntries,
        receipt: unit.receipts[0]?.status, title: unit.titleReadiness[0]?.status });
      if (!unit.vehicle.vin) issues.unshift("VIN missing");
      return { id: unit.id, vehicleId: unit.vehicle.id, inventoryNumber: unit.inventoryNumber, acquiredOn: localDay(unit.financialAcquiredAt),
        vin: unit.vehicle.vin, vehicle: name(unit.vehicle), active: unit.closedAt === null, owner: unit.ownerUser.name, caseId: source?.id, source: source?.sourceReference,
        recordedPurchaseCents: unit.costEntries.length === 1 && unit.costEntries[0].currency === "USD" ? unit.costEntries[0].amountCents : null, issues };
    }) };
}
