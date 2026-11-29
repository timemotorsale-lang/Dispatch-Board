import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { businessDate } from "@/lib/money-resources";
import { evidenceOverlap } from "@/lib/accounting-console/review-assistant";
import { receiptBankCandidates } from "@/lib/accounting-console/sales-evidence";
import { emptyAccountingState, type AccountingState } from "@/lib/accounting-console/types";
import { readStructuredDocument } from "@/server/document-library/read-document";
import { prisma } from "@/server/db/client";
import { AccountingError, type AccountingAccess } from "./policy";

export const maxReceiptBytes = 5_000_000;
const columns = Prisma.sql`"id"::text, "fileName", "createdAt", "merchant", to_char("receiptDate", 'YYYY-MM-DD') AS date, "amountCents", "targetKind", "targetId", "targetLabel", "targetContext", "targetAccount", to_char("targetDate", 'YYYY-MM-DD') AS "targetDate"`;
export type ReceiptRow = {
  id: string; fileName: string; createdAt: string; merchant: string | null; date: string | null; amountCents: number | null;
  targetKind: "bank" | "bill" | "payment" | null; targetId: string | null;
  targetLabel: string | null; targetContext: string | null; targetAccount: string | null; targetDate: string | null;
};
export type ReceiptCandidate = {
  id: string; kind: "bank" | "bill" | "payment"; date: string; label: string; context: string; accountId?: string; reason?: string;
};
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000);
function details(input: Record<string, unknown>) {
  const merchant = typeof input.merchant === "string" ? input.merchant.trim() : "";
  let date: string;
  try { date = businessDate(typeof input.date === "string" ? input.date : ""); }
  catch { throw new AccountingError("Enter the date printed on the receipt."); }
  const amount = typeof input.amount === "string" ? /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(input.amount.trim()) : null;
  const cents = amount ? Number(amount[1]) * 100 + Number((amount[2] ?? "").padEnd(2, "0")) : 0;
  if (!merchant || merchant.length > 120 || cents < 1 || cents > 2_000_000_000) throw new AccountingError("Enter a merchant and a positive receipt amount.");
  return { merchant, date, cents };
}
function idOf(value: unknown) {
  if (typeof value !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) throw new AccountingError("Choose a receipt.", 404);
  return value;
}
export function receiptType(bytes: Uint8Array) {
  const head = Buffer.from(bytes.subarray(0, 8));
  if (head.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (head[0] === 255 && head[1] === 216 && head[2] === 255) return "image/jpeg";
  if (head.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  throw new AccountingError("Use a PDF, JPEG or PNG receipt.", 415);
}
export async function listReceipts(access: AccountingAccess, attached: boolean, page: number) {
  const size = 25;
  const rows = await prisma.$queryRaw<ReceiptRow[]>`SELECT ${columns} FROM "AccountingReceiptEvidence"
    WHERE "organizationId" = ${access.organizationId} AND ("targetId" IS NOT NULL) = ${attached}
    ORDER BY "createdAt" DESC, "id" DESC LIMIT ${size + 1} OFFSET ${page * size}`;
  return { receipts: rows.slice(0, size), more: rows.length > size };
}
export async function saveReceipt(access: AccountingAccess, bytes: Uint8Array, name: string) {
  const contentType = receiptType(bytes);
  const fileName = name.replace(/[\x00-\x1f\x7f/\\]/g, "_").trim().slice(0, 140) || "Receipt";
  const digest = createHash("sha256").update(bytes).digest("hex");
  const inserted = await prisma.$queryRaw<ReceiptRow[]>`INSERT INTO "AccountingReceiptEvidence"
    ("id","organizationId","digest","fileName","contentType","original","createdBy")
    VALUES (${randomUUID()}::uuid,${access.organizationId},${digest},${fileName},${contentType},${bytes},${access.user.id})
    ON CONFLICT ("organizationId","digest") DO NOTHING RETURNING ${columns}`;
  const receipt = inserted[0] ?? (await prisma.$queryRaw<ReceiptRow[]>`SELECT ${columns} FROM "AccountingReceiptEvidence"
    WHERE "organizationId" = ${access.organizationId} AND "digest" = ${digest}`)[0];
  if (!receipt) throw new AccountingError("The receipt could not be saved. Try uploading it again.", 503);
  return { receipt, duplicate: !inserted.length };
}
export async function receiptsForSource(access: AccountingAccess, kind: string | null, id: string) {
  if ((kind !== "bank" && kind !== "bill" && kind !== "payment") || !id || id.length > 160) throw new AccountingError("Choose a source record.");
  const rows = await prisma.$queryRaw<ReceiptRow[]>`SELECT ${columns} FROM "AccountingReceiptEvidence"
    WHERE "organizationId" = ${access.organizationId} AND "targetKind" = ${kind} AND "targetId" = ${id}
    ORDER BY "attachedAt" DESC, "id" LIMIT 26`;
  return { receipts: rows.slice(0, 25), more: rows.length > 25 };
}
export async function originalReceipt(access: AccountingAccess, id: unknown) {
  const [row] = await prisma.$queryRaw<Array<{ fileName: string; contentType: string; original: Uint8Array }>>`
    SELECT "fileName","contentType","original" FROM "AccountingReceiptEvidence"
    WHERE "organizationId" = ${access.organizationId} AND "id" = ${idOf(id)}::uuid`;
  if (!row) throw new AccountingError("Receipt not found.", 404);
  return row;
}
let reading = false;
export async function scanReceipt(access: AccountingAccess, id: unknown) {
  const { fileName, contentType, original } = await originalReceipt(access, id);
  if (reading) throw new AccountingError("Another receipt is being read. Try again shortly or enter its details manually.", 429);
  reading = true;
  try {
    const result = await readStructuredDocument("EXPENSE", new File([new Uint8Array(original)], fileName, { type: contentType }));
    const fields = Object.fromEntries(result.fields.filter(field => ["merchant", "businessDate", "amount"].includes(field.key) && field.value).map(field => [field.key, field.value]));
    return { fields, warning: !Object.keys(fields).length ? "No receipt details could be read. Enter them from the original." : "Check the suggested details against the original before looking for matches." };
  } catch {
    throw new AccountingError("Automatic reading did not finish. The original is saved. Enter the details from the receipt.", 422);
  } finally { reading = false; }
}

export async function updateReceipt(access: AccountingAccess, input: Record<string, unknown>) {
  const id = idOf(input.id);
  const [receipt] = await prisma.$queryRaw<ReceiptRow[]>`SELECT ${columns} FROM "AccountingReceiptEvidence"
    WHERE "organizationId" = ${access.organizationId} AND "id" = ${id}::uuid`;
  if (!receipt) throw new AccountingError("Receipt not found.", 404);
  if (receipt.targetKind) throw new AccountingError("This receipt is already attached. Refresh the inbox.", 409);
  const data = details(input);
  const { merchant, date, cents } = data;
  const organizationId = access.organizationId;
  const range = { gte: shift(date, -5), lte: shift(date, 5) };
  const [pilot, bills, payments] = await Promise.all([
    prisma.accountingConsolePilot.findUnique({ where: { organizationId }, select: { state: true } }),
    prisma.vendorBillingDocument.findMany({
      where: { organizationId, kind: "INVOICE", direction: "PAYABLE", status: { in: ["POSTED", "DISPUTED"] }, amountCents: cents, issueDate: range },
      select: { id: true, vendorId: true, number: true, issueDate: true, vendor: { select: { name: true } } },
      orderBy: [{ issueDate: "desc" }, { id: "asc" }], take: 26,
    }),
    prisma.vendorBillingSettlement.findMany({
      where: { organizationId, kind: "PAYMENT", amountCents: cents, date: range },
      select: { id: true, vendorId: true, reference: true, date: true, vendor: { select: { name: true } } },
      orderBy: [{ date: "desc" }, { id: "asc" }], take: 26,
    }),
  ]);

  const day = (date: Date) => date.toISOString().slice(0, 10);
  const candidates: ReceiptCandidate[] = [
    ...receiptBankCandidates(pilot ? pilot.state as unknown as AccountingState : emptyAccountingState(), date, cents),
    ...bills.map(b => ({ id: b.id, kind: "bill" as const, date: day(b.issueDate), label: b.vendor.name, context: b.number, accountId: b.vendorId })),
    ...payments.map(b => ({ id: b.id, kind: "payment" as const, date: day(b.date), label: b.vendor.name, context: b.reference, accountId: b.vendorId })),
  ];
  if (input.action === "attach") {
    const target = candidates.find(item => item.id === input.targetId && item.kind === input.targetKind);
    if (!target || receipt.merchant !== merchant || receipt.date !== date || receipt.amountCents !== cents) {
      throw new AccountingError("Review the current matches again before attaching.", 409);
    }
    const updated = await prisma.$executeRaw`UPDATE "AccountingReceiptEvidence" SET
      "targetKind" = ${target.kind}, "targetId" = ${target.id}, "targetLabel" = ${target.label}, "targetContext" = ${target.context},
      "targetAccount" = ${target.accountId ?? null}, "targetDate" = ${target.date}::date, "attachedBy" = ${access.user.id}, "attachedAt" = CURRENT_TIMESTAMP
      WHERE "organizationId" = ${organizationId} AND "id" = ${id}::uuid AND "targetId" IS NULL
        AND "merchant" = ${merchant} AND "receiptDate" = ${date}::date AND "amountCents" = ${cents}`;
    if (!updated) throw new AccountingError("This receipt changed. Review it again before attaching.", 409);
    return { attached: true };
  }
  const updated = await prisma.$executeRaw`UPDATE "AccountingReceiptEvidence"
    SET "merchant" = ${merchant}, "receiptDate" = ${date}::date, "amountCents" = ${cents}
    WHERE "organizationId" = ${organizationId} AND "id" = ${id}::uuid AND "targetId" IS NULL`;
  if (!updated) throw new AccountingError("This receipt changed. Refresh the inbox.", 409);
  const comparisons = candidates.map(candidate => {
    const overlap = evidenceOverlap(merchant, candidate.label);
    const days = Math.abs(Date.parse(candidate.date) - Date.parse(date)) / 86400000;
    return { candidate, overlap, days };
  }).sort((a, b) => b.overlap - a.overlap || a.days - b.days || a.candidate.kind.localeCompare(b.candidate.kind) || a.candidate.id.localeCompare(b.candidate.id));
  return { candidates: comparisons.slice(0, 25).map(({ candidate, overlap, days }) => ({ ...candidate,
    reason: ["Exact amount", days ? days + (days === 1 ? " day apart" : " days apart") : "Same date", ...(overlap ? ["Merchant wording overlaps"] : [])].join(" · "),
  })), more: candidates.length > 25 };
}
