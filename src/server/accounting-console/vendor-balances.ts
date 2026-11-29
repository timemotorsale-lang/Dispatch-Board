import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { summarizeVendorBalances } from "@/lib/accounting-console/vendor-balances";

const rowLimit = 1000;
const day = (value: Date) => value.toISOString().slice(0, 10);

export async function readAccountingVendorBalances(organizationId: string, today: string) {
  const cutoff = new Date(today + "T00:00:00Z");
  return prisma.$transaction(async tx => {
    // Filter open documents before limiting the queue. Signed reversal allocations are included as of cutoff.
    const openIds = await tx.$queryRaw<{ id: string }[]>`
      SELECT d."id"
      FROM "VendorBillingDocument" d
      LEFT JOIN (
        SELECT "documentId", SUM("amountCents") AS applied
        FROM "VendorBillingAllocation"
        WHERE "organizationId" = ${organizationId} AND "effectiveDate" <= ${today}::date
        GROUP BY "documentId"
      ) a ON a."documentId" = d."id"
      WHERE d."organizationId" = ${organizationId}
        AND d."issueDate" <= ${today}::date
        AND d."status" IN ('POSTED', 'DISPUTED')
        AND d."direction" IN ('PAYABLE', 'RECEIVABLE')
        AND d."amountCents" <> COALESCE(a.applied, 0)
      ORDER BY d."dueDate", d."id"
      LIMIT ${rowLimit + 1}::int
    `;
    const rows = await tx.vendorBillingDocument.findMany({
      where: { organizationId, id: { in: openIds.slice(0, rowLimit).map(row => row.id) } },
      select: {
        id: true, vendorId: true, direction: true, number: true, dueDate: true, amountCents: true, status: true,
        vendor: { select: { name: true } },
        dueItems: { orderBy: { dueDate: "asc" }, select: { dueDate: true, amountCents: true } },
        allocations: { where: { organizationId, effectiveDate: { lte: cutoff } }, select: { amountCents: true } }
      }
    });
    return summarizeVendorBalances(rows.map(row => ({
      id: row.id, vendorId: row.vendorId, vendorName: row.vendor.name, direction: row.direction === "PAYABLE" ? "PAYABLE" : "RECEIVABLE",
      number: row.number, dueDate: day(row.dueDate), amountCents: row.amountCents, disputed: row.status === "DISPUTED",
      dueItems: row.dueItems.map(item => ({ dueDate: day(item.dueDate), amountCents: item.amountCents })),
      allocations: row.allocations
    })), today, openIds.length <= rowLimit);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
