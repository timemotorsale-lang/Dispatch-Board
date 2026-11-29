import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { closeMonthRange } from "@/lib/accounting-console/month-close";
import { prisma } from "@/server/db/client";
import { AccountingError, type AccountingAccess } from "./policy";
import type { AccountingCommand } from "./workflow";

const iso = (value: Date) => value.toISOString().slice(0, 10);
const currentMonth = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date()).slice(0, 7);
const fail = (message: string, status = 400): never => { throw new AccountingError(message, status); };
type CloseRow = { reviewedRevision: bigint | null; id: string; through: Date; closedBy: string; closedAt: Date; reviewReference: string; reopenedBy: string | null; reopenedAt: Date | null; reopenReason: string | null };

async function lockOrganization(tx: Prisma.TransactionClient, organizationId: string) {
  await tx.$queryRaw`SELECT accounting_shadow_lock_org(${organizationId}::text,true)`;
}

async function revision(tx: Prisma.TransactionClient, organizationId: string) {
  const [row] = await tx.$queryRaw<{ revision: bigint }[]>`SELECT "revision" FROM "AccountingShadowLedgerVersion" WHERE "organizationId"=${organizationId}`;
  return String(row?.revision ?? 0);
}

async function active(tx: Prisma.TransactionClient, organizationId: string) {
  const [row] = await tx.$queryRaw<CloseRow[]>`
    SELECT * FROM "AccountingShadowClose"
    WHERE "organizationId"=${organizationId} AND "reopenedAt" IS NULL
    ORDER BY "through" DESC, "closedAt" DESC LIMIT 1
  `;
  return row ?? null;
}

export async function assertShadowDateOpen(tx: Prisma.TransactionClient, organizationId: string, date: Date) {
  await lockOrganization(tx, organizationId);
  const period = await active(tx, organizationId);
  if (period && date <= period.through) fail("Shadow ledger is locked through " + iso(period.through) + ". Use an open accounting date or have a reviewer reopen the latest lock.", 409);
}

export async function readShadowPeriods(tx: Prisma.TransactionClient, organizationId: string) {
  const current = await active(tx, organizationId);
  const history = await tx.$queryRaw<CloseRow[]>`
    SELECT * FROM "AccountingShadowClose" WHERE "organizationId"=${organizationId}
    ORDER BY "closedAt" DESC, "id" DESC LIMIT 36
  `;
  return {
    revision: await revision(tx, organizationId),
    lockedThrough: current ? iso(current.through) : null, currentId: current?.id ?? null,
    history: history.map(row => ({
      id: row.id, through: iso(row.through), closedBy: row.closedBy, closedAt: row.closedAt.toISOString(),
      reviewedRevision: row.reviewedRevision === null ? null : String(row.reviewedRevision),
      reviewReference: row.reviewReference, reopenedBy: row.reopenedBy, reopenedAt: row.reopenedAt?.toISOString() ?? null, reopenReason: row.reopenReason
    })),
  };
}

function auditText(value: unknown, label: string) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < 12 || text.length > 250 || /[\u0000-\u001f\u007f]/.test(text)) fail("Enter a " + label + " of 12 to 250 characters.");
  return text;
}

export async function runShadowPeriodCommand(access: AccountingAccess, input: AccountingCommand) {
  if (!access.canReview) return fail("An accounting reviewer must lock or reopen shadow periods.", 403);
  const { organizationId, user } = access;
  if (input.action === "SHADOW_LOCK") {
    const month = typeof input.month === "string" ? input.month : "";
    const dates = closeMonthRange(month);
    if (!dates || month >= currentMonth()) return fail("Choose a completed calendar month.");
    const reference = auditText(input.reference, "review reference");
    const through = dates.to;
    const expected = typeof input.expectedRevision === "string" ? input.expectedRevision : "";
    if (!/^\d{1,19}$/.test(expected)) return fail("Open the month-end trial balance before locking.");
    return prisma.$transaction(async tx => {
      await lockOrganization(tx, organizationId);
      const current = await active(tx, organizationId);
      if (current && iso(current.through) >= through) {
        if (iso(current.through) === through && current.closedBy === user.id && current.reviewReference === reference) return { id: current.id };
        return fail("Choose a month after the current lock. Earlier periods are already protected.", 409);
      }
      const waiting = await tx.accountingShadowJournal.count({
        where: { organizationId, status: "DRAFT", postingDate: { lte: new Date(through + "T00:00:00Z") } }
      });
      if (waiting > 0) return fail(waiting + " journal draft(s) dated through this month are awaiting review. Post or discard them before locking.", 409);
      if (expected !== await revision(tx, organizationId)) return fail("The shadow ledger changed since review. Reopen the month-end trial balance, then lock again.", 409);
      const id = randomUUID();
      await tx.$executeRaw`
        INSERT INTO "AccountingShadowClose" ("organizationId","id","through","closedBy","reviewReference","reviewedRevision")
        VALUES (${organizationId},${id},${through}::date,${user.id},${reference},${expected}::bigint)
      `;
      return { id };
    });
  }
  if (input.action !== "SHADOW_REOPEN") return fail("Choose a period action.");
  const id = typeof input.id === "string" ? input.id : "";
  const reason = auditText(input.reason, "reopen reason");
  return prisma.$transaction(async tx => {
    await lockOrganization(tx, organizationId);
    const [row] = await tx.$queryRaw<CloseRow[]>`
      SELECT * FROM "AccountingShadowClose" WHERE "organizationId"=${organizationId} AND "id"=${id}
    `;
    if (!row) return fail("That shadow close was not found.", 404);
    if (row.reopenedAt && row.reopenedBy === user.id && row.reopenReason === reason) return { id };
    const current = await active(tx, organizationId);
    if (current?.id !== id) return fail("Only the newest active shadow close can be reopened.", 409);
    await tx.$executeRaw`
      UPDATE "AccountingShadowClose" SET "reopenedBy"=${user.id},"reopenedAt"=CURRENT_TIMESTAMP,"reopenReason"=${reason}
      WHERE "organizationId"=${organizationId} AND "id"=${id}
    `;
    return { id };
  });
}
