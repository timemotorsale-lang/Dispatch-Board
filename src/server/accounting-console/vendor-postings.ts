import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { isShadowCode } from "@/lib/accounting-console/shadow-journal";
import { vendorPostingLines, type VendorPostingSource } from "@/lib/accounting-console/vendor-postings";
import { prisma } from "@/server/db/client";
import { AccountingError, type AccountingAccess } from "./policy";
import { assertShadowDateOpen } from "./shadow-period";
import type { AccountingCommand } from "./workflow";

type Invoice = Omit<VendorPostingSource, "issueDate"> & { issueDate: Date };
const iso = (date: Date) => date.toISOString().slice(0, 10);
const dateToday = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date());

export async function readVendorPostingQueue(tx: Prisma.TransactionClient, organizationId: string, today: string) {
  const rows = await tx.$queryRaw<Invoice[]>`
    SELECT d."id", d."vendorId", v."name" AS "vendorName", d."number", d."title", d."direction", d."issueDate", d."amountCents", d."version"
    FROM "VendorBillingDocument" d JOIN "Vendor" v ON v."organizationId"=d."organizationId" AND v."id"=d."vendorId"
    WHERE d."organizationId"=${organizationId} AND v."archivedAt" IS NULL AND d."status"='POSTED' AND d."kind"='INVOICE' AND d."taxCents"=0
      AND d."direction" IN ('PAYABLE','RECEIVABLE') AND d."issueDate"<=${today}::date
      AND NOT EXISTS (SELECT 1 FROM "AccountingShadowJournal" j WHERE j."organizationId"=d."organizationId"
        AND j."vendorDocumentId"=d."id" AND j."status"<>'DISCARDED')
      AND NOT EXISTS (SELECT 1 FROM "AccountingShadowClose" c WHERE c."organizationId"=d."organizationId"
        AND c."reopenedAt" IS NULL AND c."through">=d."issueDate")
    ORDER BY d."issueDate" DESC, d."id" DESC LIMIT 26
  `;
  return { sources: rows.slice(0, 25).map(row => ({ ...row, issueDate: iso(row.issueDate) })), hasMore: rows.length > 25 };
}

export async function readJournalVendorSources(tx: Prisma.TransactionClient, organizationId: string, ids: string[]) {
  if (!ids.length) return [];
  return tx.$queryRaw<{ id: string; vendorId: string; vendorDocumentId: string }[]>`
    SELECT "id","vendorId","vendorDocumentId" FROM "AccountingShadowJournal"
    WHERE "organizationId"=${organizationId} AND "id" IN (${Prisma.join(ids)}) AND "vendorDocumentId" IS NOT NULL
  `;
}

async function readInvoice(tx: Prisma.TransactionClient, organizationId: string, docId: string) {
  const [row] = await tx.$queryRaw<Invoice[]>`
    SELECT d."id",d."vendorId",v."name" AS "vendorName",d."number",d."title",d."direction",d."issueDate",d."amountCents",d."version"
    FROM "VendorBillingDocument" d JOIN "Vendor" v ON v."organizationId"=d."organizationId" AND v."id"=d."vendorId"
    WHERE d."organizationId"=${organizationId} AND d."id"=${docId} AND v."archivedAt" IS NULL AND d."status"='POSTED' AND d."kind"='INVOICE'
      AND d."taxCents"=0 AND d."direction" IN ('PAYABLE','RECEIVABLE') FOR SHARE OF d
  `;
  return row ?? null;
}

export async function validateVendorJournal(tx: Prisma.TransactionClient, organizationId: string, id: string) {
  const [record] = await tx.$queryRaw<{ vendorDocumentId: string; vendorDocumentVersion: number }[]>`
    SELECT "vendorDocumentId","vendorDocumentVersion" FROM "AccountingShadowJournal"
    WHERE "organizationId"=${organizationId} AND "id"=${id} AND "vendorDocumentId" IS NOT NULL
  `;
  if (!record) return;
  const invoice = await readInvoice(tx, organizationId, record.vendorDocumentId);
  if (!invoice || invoice.version !== record.vendorDocumentVersion) {
    throw new AccountingError("The vendor invoice changed after this draft was prepared. Discard the draft and prepare it again after reviewing the vendor record.", 409);
  }
}

export async function prepareVendorJournal(access: AccountingAccess, input: AccountingCommand) {
  const { organizationId, user } = access;
  const { requestKey, documentId, offset, sourceVersion } = input;
  if (typeof requestKey !== "string" || !/^[A-Za-z0-9_-]{12,92}$/.test(requestKey) || typeof documentId !== "string" || !documentId || documentId.length > 128 || !isShadowCode(offset) || typeof sourceVersion !== "number" || !Number.isInteger(sourceVersion) || sourceVersion < 1) {
    throw new AccountingError("Choose an eligible invoice and its offset account.");
  }
  if (input.noPriorManualJournal !== true) throw new AccountingError("Check that this invoice is not already represented by a manual shadow journal.");
  const fingerprint = createHash("sha256").update(JSON.stringify([user.id, documentId, offset, sourceVersion, "VENDOR"])).digest("hex");
  try {
    return await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT accounting_shadow_lock_org(${organizationId}::text,true)`;
      const previous = await tx.accountingShadowJournal.findUnique({ where: { organizationId_requestKey: { organizationId, requestKey } } });
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new AccountingError("This save reference was already used for different journal data.", 409);
        return { id: previous.id };
      }
      const invoice = await readInvoice(tx, organizationId, documentId);
      if (!invoice || iso(invoice.issueDate) > dateToday()) throw new AccountingError("Only an eligible posted vendor invoice can be proposed. Refresh the list or review the vendor record.", 409);
      if (sourceVersion !== invoice.version) throw new AccountingError("The invoice changed since it was selected. Reload the ledger and review the current invoice.", 409);
      await assertShadowDateOpen(tx, organizationId, invoice.issueDate);
      const lines = vendorPostingLines(invoice, offset);
      if (!lines) throw new AccountingError("Choose an offset account supported for this invoice direction.");
      const id = randomUUID();
      const description = invoice.title.slice(0, 250);
      const reference = (invoice.vendorName + " · " + invoice.number).slice(0, 180);
      await tx.$executeRaw`
        INSERT INTO "AccountingShadowJournal" ("organizationId","id","requestKey","fingerprint","postingDate",
          "description","reference","createdBy","vendorId","vendorDocumentId","vendorDocumentVersion")
        VALUES (${organizationId},${id},${requestKey},${fingerprint},${iso(invoice.issueDate)}::date,${description},${reference},
          ${user.id},${invoice.vendorId},${invoice.id},${invoice.version}::int)
      `;
      await tx.accountingShadowLine.createMany({ data: lines.map((line, index) => ({ ...line, organizationId, journalId: id, position: index + 1 })) });
      return { id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || (error.code === "P2010" && error.meta?.code === "23505"))) {
      throw new AccountingError("This vendor invoice already has a shadow journal. Refresh and review the existing entry.", 409);
    }
    throw error;
  }
}
