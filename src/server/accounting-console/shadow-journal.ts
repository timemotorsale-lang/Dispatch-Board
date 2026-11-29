import { routineRequestPrefix, routineTransactionLines } from "@/lib/accounting-console/routine-transactions";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { isShadowCode, reverseShadowLines, validShadowLines, type ShadowLine, type ShadowView } from "@/lib/accounting-console/shadow-journal";
import { AccountingError, type AccountingAccess } from "./policy";
import { centsFromDollars, type AccountingCommand } from "./workflow";
import { readShadowTrial } from "./shadow-reports";
import { readJournalVendorSources, readVendorPostingQueue, validateVendorJournal } from "./vendor-postings";
import { assertShadowDateOpen, readShadowPeriods } from "./shadow-period";

const dateText = (date: Date) => date.toISOString().slice(0, 10);
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date());
const linesInclude = { lines: { orderBy: { position: "asc" as const } } };
const fail = (message: string, status = 400): never => { throw new AccountingError(message, status); };
const digest = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const keyOf = (organizationId: string, id: string) => ({ organizationId_id: { organizationId, id } });
const requestOf = (organizationId: string, requestKey: string) => ({ organizationId_requestKey: { organizationId, requestKey } });
const statusIs = (error: unknown, code: string) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
function field(value: unknown, label: string, max: number, min = 1) {
  const result = typeof value === "string" ? value.trim() : "";
  if (result.length < min || result.length > max || /[\u0000-\u001f\u007f]/.test(result)) fail("Enter a valid " + label + ".");
  return result;
}
function day(value: unknown, max = today()) {
  const text = field(value, "accounting date", 10, 10);
  const date = new Date(text + "T00:00:00.000Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(date.getTime()) || dateText(date) !== text || text > max) fail("Choose a valid accounting date no later than today.");
  return date;
}
function readLines(input: unknown): ShadowLine[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > 40) return fail("Enter between 2 and 40 journal lines.");
  const lines = input.map((raw: unknown): ShadowLine => {
    if (!raw || typeof raw !== "object") return fail("Enter a valid journal line.");
    const { code, amount, side } = raw as Record<string, unknown>;
    if (!isShadowCode(code) || (side !== "DEBIT" && side !== "CREDIT")) return fail("Choose an account and a debit or credit for each line.");
    return { code, side, cents: centsFromDollars(amount) };
  });
  if (!validShadowLines(lines)) fail("Use positive amounts on at least two different accounts, with equal debits and credits.");
  return lines;
}
function storedLines(lines: { code: string; side: string; cents: number }[]): ShadowLine[] {
  const result = lines.map((line): ShadowLine => {
    if (!isShadowCode(line.code) || (line.side !== "DEBIT" && line.side !== "CREDIT")) return fail("An existing journal line cannot be read.", 409);
    return { code: line.code, side: line.side, cents: line.cents };
  });
  return result;
}
function sameRequest(previous: { id: string; fingerprint: string }, fingerprint: string) {
  if (previous.fingerprint !== fingerprint) return fail("This save reference was already used for different journal data.", 409);
  return previous.id;
}

export async function readShadowJournal(access: AccountingAccess, selected?: string, scope?: "transactions", journalId?: string): Promise<ShadowView> {
  const currentDay = today();
  const effective = day(selected ?? currentDay, currentDay);
  const organizationId = access.organizationId;
  const asOf = dateText(effective);
  return prisma.$transaction(async tx => {
    const capturedAt = new Date().toISOString();
    const filter = scope === "transactions" ? { requestKey: { startsWith: routineRequestPrefix } } : journalId ? { id: journalId } : {};
    const draftWhere = { organizationId, ...filter, status: "DRAFT" };
    const order = [{ postingDate: "desc" as const }, { createdAt: "desc" as const }, { id: "desc" as const }];
    const include = { ...linesInclude, reversedBy: { select: { id: true, postingDate: true } } };
    const drafts = await tx.accountingShadowJournal.count({ where: draftWhere });
    const queued = await tx.accountingShadowJournal.findMany({ where: draftWhere, orderBy: order, take: 101, include });
    const history = queued.length > 100 ? [] : await tx.accountingShadowJournal.findMany({
      where: { organizationId, ...filter, status: { not: "DRAFT" }, postingDate: { lte: effective } },
      orderBy: order, take: 101 - queued.length, include
    });
    const entries = [...queued, ...history];
    const trial = scope || journalId ? [] : await readShadowTrial(tx, organizationId, asOf);
    const sources = new Map((await readJournalVendorSources(tx, organizationId, entries.slice(0, 100).map(entry => entry.id)))
      .map(row => [row.id, { vendorId: row.vendorId, documentId: row.vendorDocumentId }]));
    return {
      vendorQueue: scope || journalId ? { sources: [], hasMore: false } : await readVendorPostingQueue(tx, organizationId, currentDay),
      periods: await readShadowPeriods(tx, organizationId),
      asOf, today: currentDay, capturedAt, drafts, hasMore: entries.length > 100,
      entries: entries.slice(0, 100).map(entry => ({
        id: entry.id, postingDate: dateText(entry.postingDate), description: entry.description,
        reference: entry.reference, status: entry.status as ShadowView["entries"][number]["status"],
        createdBy: entry.createdBy, resolvedBy: entry.resolvedBy, resolvedAt: entry.resolvedAt?.toISOString() ?? null,
        reversedById: entry.reversedBy?.id ?? null,
        reversedOn: entry.reversedBy ? dateText(entry.reversedBy.postingDate) : null,
        reversalOfId: entry.reversalOfId, routine: entry.requestKey.startsWith(routineRequestPrefix), lines: storedLines(entry.lines), vendorSource: sources.get(entry.id)
      })),
      trial
    };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

export async function runShadowCommand(access: AccountingAccess, input: AccountingCommand) {
  const organizationId = access.organizationId, actor = access.user.id;
  const action = input.action;
  if (action === "SHADOW_DRAFT" || action === "SHADOW_REVERSE" || action === "SHADOW_TRANSACTION") {
    const routine = action === "SHADOW_TRANSACTION";
    if (action === "SHADOW_REVERSE" && !access.canReview) fail("An accounting reviewer must reverse a posted journal.", 403);
    const postingDate = day(input.postingDate);
    const reversalOfId = action === "SHADOW_REVERSE" ? field(input.id, "journal", 92) : null;
    const description = action !== "SHADOW_REVERSE" ? field(input.description, "description", 250) : "Reversal — " + field(input.reason, "reversal reason", 200, 12);
    const reference = action !== "SHADOW_REVERSE" ? field(input.reference, "supporting document reference", 180) : "Reversal of " + reversalOfId;
    const requestKey = routine ? routineRequestPrefix + digest([reference.toLowerCase().replace(/\s+/g, " ")])
      : field(input.requestKey, "save reference", 92, 12);
    if (!routine && requestKey.startsWith(routineRequestPrefix)) return fail("Enter a valid save reference.");
    const lines = routine ? routineTransactionLines(input.kind, input.category, centsFromDollars(input.amount))
      : action === "SHADOW_DRAFT" ? readLines(input.lines) : null;
    if (routine && !lines) return fail("Choose a valid transaction category and enter an amount greater than zero.");
    const fingerprint = digest([routine ? null : actor, action, dateText(postingDate), description, routine ? requestKey : reference, lines]);
    const replay = (previous: { id: string; fingerprint: string; status: string }) => {
      if (routine && (previous.fingerprint !== fingerprint || previous.status === "DISCARDED")) {
        return fail("This receipt reference is already on file. Review the existing transaction before recording a correction.", 409);
      }
      return sameRequest(previous, fingerprint);
    };
    try {
      const id = await prisma.$transaction(async tx => {
        const previous = await tx.accountingShadowJournal.findUnique({ where: requestOf(organizationId, requestKey) });
        if (previous) return replay(previous);
        await assertShadowDateOpen(tx, organizationId, postingDate);
        let postingLines = lines;
        if (reversalOfId) {
          const original = await tx.accountingShadowJournal.findUnique({ where: keyOf(organizationId, reversalOfId), include: { ...linesInclude, reversedBy: true } });
          if (!original) return fail("That journal was not found.", 404);
          if (original.status !== "POSTED" || original.reversalOfId || original.reversedBy) return fail("Only an original posted journal that has not been reversed can be reversed.", 409);
          if (postingDate < original.postingDate) return fail("A reversal cannot be dated earlier than the original journal.");
          postingLines = reverseShadowLines(storedLines(original.lines));
        }
        if (!postingLines || !validShadowLines(postingLines)) return fail("This journal is not balanced.");
        const id = randomUUID();
        await tx.accountingShadowJournal.create({ data: { organizationId, id, requestKey, fingerprint, postingDate, description, reference, createdBy: actor } });
        await tx.accountingShadowLine.createMany({ data: postingLines.map((line, index) => ({ ...line, organizationId, journalId: id, position: index + 1 })) });
        if (reversalOfId) await tx.accountingShadowJournal.update({
          where: keyOf(organizationId, id), data: { reversalOfId, status: "POSTED", resolvedBy: actor, resolvedAt: new Date() }
        });
        return id;
      });
      return { id };
    } catch (error) {
      if (!statusIs(error, "P2002")) throw error;
      const previous = await prisma.accountingShadowJournal.findUnique({ where: requestOf(organizationId, requestKey) });
      if (previous) return { id: replay(previous) };
      return fail(routine ? "The transaction could not be saved. Refresh and check whether it already exists." : "Another reviewer already reversed this journal. Refresh the ledger.", 409);
    }
  }
  if (action !== "SHADOW_POST" && action !== "SHADOW_DISCARD") return fail("Choose a journal action.");
  if (action === "SHADOW_POST" && !access.canReview) return fail("An accounting reviewer must post this draft.", 403);
  const id = field(input.id, "journal", 92);
  const nextStatus = action === "SHADOW_POST" ? "POSTED" : "DISCARDED";
  return prisma.$transaction(async tx => {
    const entry = await tx.accountingShadowJournal.findUnique({ where: keyOf(organizationId, id), include: linesInclude });
    if (!entry) return fail("That journal was not found.", 404);
    if (action === "SHADOW_POST" && entry.createdBy === actor) return fail("A different accounting reviewer must post this draft.", 403);
    if (action === "SHADOW_DISCARD" && !access.canReview && entry.createdBy !== actor) return fail("Only the preparer or a reviewer can discard this draft.", 403);
    if (entry.status === nextStatus && entry.resolvedBy === actor) return { id };
    if (entry.status !== "DRAFT") return fail("The journal is no longer a draft. Refresh the ledger.", 409);
    await assertShadowDateOpen(tx, organizationId, entry.postingDate);
    if (action === "SHADOW_POST") await validateVendorJournal(tx, organizationId, entry.id);
    if (action === "SHADOW_POST" && !validShadowLines(storedLines(entry.lines))) return fail("The journal does not balance.", 409);
    const result = await tx.accountingShadowJournal.updateMany({
      where: { organizationId, id, status: "DRAFT" }, data: { status: nextStatus, resolvedBy: actor, resolvedAt: new Date() }
    });
    if (result.count !== 1) return fail("Another reviewer changed this journal. Refresh the ledger.", 409);
    return { id };
  });
}
