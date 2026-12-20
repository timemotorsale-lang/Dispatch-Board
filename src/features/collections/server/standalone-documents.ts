import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { chicagoToday } from "../domain/money-dates";
import { prepareStandaloneDocuments, STANDALONE_DOCUMENT_KINDS, STANDALONE_NOTICE, type StandaloneDocument } from "../domain/standalone-documents";
import { collectionsAccess, recordAccountEvent } from "./access";
import { saved, readStandaloneEntries } from "./contract-opening";
import { buildFinancialDocumentPdf } from "./financial-document-pdf";

const EVENT = "STANDALONE_FINANCIAL_DOCUMENT_GENERATED";
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const fingerprint = (value: unknown) => hash(JSON.stringify(value));

async function prepare(db: Prisma.TransactionClient, org: string, openingId: string, month: unknown) {
  const row = await db.collectionContractOpening.findFirst({ where: { id: openingId, organizationId: org } });
  if (!row) throw new CollectionsError("This standalone contract is not available.", 404);
  if (row.status !== "OPEN") throw new CollectionsError("Only open standalone contracts can generate new evidence copies. For attached openings, review the linked account ledger.", 409);
  const p = saved(row), entries = await readStandaloneEntries(db, org, openingId), today = chicagoToday();
  if (month !== undefined && typeof month !== "string") throw new CollectionsError("Choose a valid review month.");
  let review;
  try { review = prepareStandaloneDocuments(p.terms, p.installments, p.policy, entries, today, month ?? today.slice(0, 7)); }
  catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Review this contract's signed evidence before continuing.", 409); }
  const sourceHash = fingerprint({ openingId, org, confirmed: row.confirmationHash, today, entries });
  const tokenFor = (document: StandaloneDocument | null) => document ? fingerprint({ sourceHash, document }) : null;
  return { row, p, today, review, sourceHash, tokenFor };
}

export async function getStandaloneDocuments(actor: AuthenticatedUser | null, openingId: string, month?: string) {
  const { organizationId: org } = await collectionsAccess(actor, "APPROVE_MONEY");
  const d = await prisma.$transaction(tx => prepare(tx, org, openingId, month));
  const history = await prisma.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: null, type: EVENT, after: { path: ["openingId"], equals: openingId } }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 20, select: { id: true, occurredAt: true, reason: true } });
  return { openingId, reference: d.p.reference, identity: d.p.identity, today: d.today, period: d.review.period,
    statement: { balanceCents: d.review.statementBalanceCents, reasons: d.review.statementReasons, token: d.tokenFor(d.review.statement) },
    payoff: { balanceCents: d.review.payoffBalanceCents, reasons: d.review.payoffReasons, token: d.tokenFor(d.review.payoff) },
    receipts: d.review.receipts.map(({ document, ...r }) => ({ ...r, token: d.tokenFor(document) })),
    history: history.map(h => ({ id: h.id, at: h.occurredAt.toISOString(), kind: h.reason })) };
}

export async function generateStandaloneDocument(actor: AuthenticatedUser | null, openingId: string, input: Record<string, unknown>) {
  const { organizationId: org, actor: user } = await collectionsAccess(actor, "APPROVE_MONEY");
  const kind = input.kind;
  if (typeof kind !== "string" || !(STANDALONE_DOCUMENT_KINDS as readonly string[]).includes(kind)) throw new CollectionsError("Choose a valid internal document type.");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${org}`}))`;
    const { p, review, sourceHash, tokenFor } = await prepare(tx, org, openingId, input.month);
    const receipt = review.receipts.find(r => r.id === input.transactionId);
    const document = kind === "STATEMENT" ? review.statement : kind === "PAYOFF_REVIEW" ? review.payoff : receipt?.document?.kind === kind ? receipt.document : null;
    if (!document) throw new CollectionsError("This document is not available; review the selected period and evidence before downloading.", 409);
    const token = tokenFor(document);
    if (typeof input.expectedToken !== "string" || input.expectedToken !== token) throw new CollectionsError("The evidence changed after review. Refresh this worksheet before downloading.", 409);
    // Idempotent for this actor and reviewed snapshot, with the same org lock used by opening/entry changes.
    const generationId = fingerprint({ org, openingId, userId: user.id, token }).slice(0, 32);
    const prior = await tx.collectionAccountEvent.findFirst({ where: { organizationId: org, accountId: null, type: EVENT, userId: user.id, after: { path: ["generationId"], equals: generationId } }, select: { after: true } });
    const priorData = prior?.after as { generatedAt?: string; sha256?: string; openingId?: string } | null | undefined;
    if (prior && (!priorData?.generatedAt || priorData.openingId !== openingId)) throw new CollectionsError("The prior document generation evidence is inconsistent.", 409);
    const generatedAt = priorData?.generatedAt ?? new Date().toISOString();
    const bytes = await buildFinancialDocumentPdf({ ...document, accountName: p.identity.customerName, accountRefs: `${p.identity.vehicleLabel} | Stock ${p.identity.stockNumber ?? "not recorded"} | VIN ${p.identity.vin ?? "not recorded"}`, externalAccountId: p.reference, sourceLabel: "Signed agreement reference", notice: STANDALONE_NOTICE, generationId, generatedAt });
    const sha256 = hash(bytes);
    if (prior && priorData?.sha256 !== sha256) throw new CollectionsError("The prior generated copy does not match the current document format. Refresh the review after the document format is reconciled.", 409);
    if (!prior) await recordAccountEvent(tx, { organizationId: org, userId: user.id, type: EVENT, reason: document.kind, after: { openingId, generationId, generatedAt, kind: document.kind, asOf: document.asOf, internalOnly: true, sha256, sourceHash, basis: document.basis } });
    return { bytes, fileName: `internal-standalone-${kind.toLowerCase().replaceAll("_", "-")}-${document.asOf}-${generationId.slice(0, 8)}.pdf` };
  }, { timeout: 30_000 });
}
