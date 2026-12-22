import type { Prisma } from "@prisma/client";
import type { DirectoryDecision } from "@/server/crm-next/customer-directory-import-parser";

/** Transactional with the original CRM import receipt. Only skipped, normalized identity fields are retained.
 * Evidence remains restricted in the migration archive until management approves an archival/retention policy. */
export async function persistDirectoryExceptions(tx: Prisma.TransactionClient, organizationId: string, receiptId: string, rows: DirectoryDecision[]) {
  const skipped = rows.filter(row => row.result !== "NEW");
  for (let i = 0; i < skipped.length; i += 200) {
    await tx.migrationException.createMany({
      data: skipped.slice(i, i + 200).map(row => ({
        organizationId,
        sourceType: "CRM",
        sourceId: receiptId,
        sourceRow: row.row,
        kind: row.result === "EXISTING" ? "POSSIBLE_DUPLICATE" : "IDENTITY_REVIEW",
        message: row.reason,
        evidence: { name: row.name, phone: row.phone, homePhone: row.homePhone, email: row.email }
      })),
      skipDuplicates: true
    });
  }
}
