import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { contractReference, contractReferenceKey, openingText, prepareOpeningSchedule, prepareStandaloneEntry, matchStandaloneHistory, type StandaloneEntry, type OpeningIdentity, type OpeningSchedule, type OpeningTerms } from "../domain/contract-opening";
import { replayLedger, type Installment } from "../domain/ledger";
import { chicagoToday, dateOnly, toYmd } from "../domain/money-dates";
import { evaluateRetailMatch } from "../domain/retail-onboarding";
import { collectionsAccess, recordAccountEvent } from "./access";
import { assertShadowPostingOpen } from "./period-control";
import { loadCollectionsSettings } from "./settings-store";

type Db = Prisma.TransactionClient;
const customerSelect = { id: true, displayName: true, customerNumber: true } as const;
const vehicleSelect = { id: true, vehicleNumber: true, vin: true, stockNumber: true, year: true, make: true, model: true } as const;
const customerScope = (organizationId: string) => ({ organizationId, mergedIntoCustomerId: null, status: "ACTIVE" as const });
const vehicleScope = (organizationId: string) => ({ organizationId, mergedIntoVehicleId: null, status: { in: ["ACTIVE", "SOLD"] as ("ACTIVE" | "SOLD")[] } });
const openAccountScope = (organizationId: string) => ({ organizationId, archivedAt: null, closedStatus: null });
function vehicleLabel(v: Prisma.VehicleGetPayload<{ select: typeof vehicleSelect }>) { return [v.year, v.make, v.model].filter(Boolean).join(" ") || v.vehicleNumber; }
const short = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 120) : "";
function checked<T>(work: () => T) { try { return work(); } catch (e) { throw new CollectionsError(e instanceof Error ? e.message : "The contract information is invalid."); } }
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
const fingerprint = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

type Prepared = { identity: OpeningIdentity; reference: string; signedEvidence: string; accountType: "BHPH" | "LEASE_TO_OWN"; terms: OpeningTerms; installments: Installment[]; policy: OpeningSchedule["policy"] };

async function identity(db: Db, organizationId: string, customerId: string, vehicleId: string): Promise<OpeningIdentity | null> {
  if (!customerId || !vehicleId) return null;
  const [customer, vehicle] = await Promise.all([
    db.customer.findFirst({ where: { ...customerScope(organizationId), id: customerId }, select: customerSelect }),
    db.vehicle.findFirst({ where: { ...vehicleScope(organizationId), id: vehicleId }, select: vehicleSelect })
  ]);
  if (!customer || !vehicle || (!vehicle.vin && !vehicle.stockNumber)) return null;
  return { customerId, customerName: customer.displayName, vehicleId, vin: vehicle.vin, stockNumber: vehicle.stockNumber, vehicleLabel: vehicleLabel(vehicle) };
}
async function lockIdentity(db: Db, org: string, customerId: string, vehicleId: string) {
  await db.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId} AND "organizationId" = ${org} FOR SHARE`;
  await db.$queryRaw`SELECT id FROM "Vehicle" WHERE id = ${vehicleId} AND "organizationId" = ${org} FOR SHARE`;
}
async function prepare(db: Db, org: string, input: Record<string, unknown>): Promise<Prepared> {
  const party = await identity(db, org, short(input.customerId), short(input.vehicleId));
  if (!party) throw new CollectionsError("Select an active customer and canonical vehicle with a VIN or stock number in this company.", 409);
  const reference = checked(() => contractReference(input.reference));
  const signedEvidence = checked(() => openingText(input.signedEvidence, "where the signed agreement and its terms were verified", 5, 500));
  const accountType = input.accountType;
  if (accountType !== "BHPH" && accountType !== "LEASE_TO_OWN") throw new CollectionsError("Choose the signed contract type.");
  const settings = await loadCollectionsSettings(org, db);
  const schedule = checked(() => prepareOpeningSchedule(input, chicagoToday(), settings.ledger));
  return { identity: party, reference, signedEvidence, accountType, ...schedule };
}
export function saved(row: Prisma.CollectionContractOpeningGetPayload<object>): Prepared {
  const value: Prepared = { identity: row.identity as unknown as OpeningIdentity, reference: row.reference, signedEvidence: row.signedEvidence, accountType: row.accountType,
    terms: row.terms as unknown as OpeningTerms, installments: row.schedule as unknown as Installment[], policy: row.schedulePolicy as unknown as OpeningSchedule["policy"] };
  if (row.confirmationHash !== fingerprint(value)) throw new CollectionsError("The stored confirmation evidence is inconsistent. Ask the General Manager to review the record.", 409);
  return value;
}

async function findExistingImported(db: Db, org: string, party: OpeningIdentity) {
  const OR: Prisma.CollectionAccountWhereInput[] = [{ vehicleId: party.vehicleId }];
  if (party.vin) OR.push({ vin: { equals: party.vin, mode: "insensitive" } });
  if (party.stockNumber) OR.push({ stockNumberRaw: { equals: party.stockNumber, mode: "insensitive" } });
  return db.collectionAccount.findFirst({ where: { ...openAccountScope(org), OR }, select: { id: true, externalAccountId: true } });
}
async function latestReport(db: Db, org: string) {
  return db.collectionsImportRun.findFirst({ where: { organizationId: org, profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", status: "COMMITTED" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true } });
}
const matchSelect = { id: true, version: true, externalAccountId: true, buyerNameRaw: true, vehicleDescriptionRaw: true, vin: true, stockNumberRaw: true, customerId: true, vehicleId: true, contractDate: true,
  accountType: true, paymentAmountCents: true, paymentFrequency: true, lastImportRunId: true, missingFromImportAt: true, closedStatus: true, archivedAt: true,
  servicingContract: { select: { id: true } }, standaloneOpening: { select: { id: true } } } as const satisfies Prisma.CollectionAccountSelect;
type Match = Prisma.CollectionAccountGetPayload<{ select: typeof matchSelect }>;
function assessAttachment(openingId: string, p: Prepared, account: Match, latest: string | undefined) {
  const match = evaluateRetailMatch(p.identity, account);
  return { evidence: match.evidence, blocked: match.blocked
    ?? (account.lastImportRunId !== latest ? "This account is not present in the latest committed report." : null)
    ?? (account.standaloneOpening && account.standaloneOpening.id !== openingId ? "A different standalone contract already attaches to this account." : null)
    ?? (account.accountType !== p.accountType ? "Account type differs. Confirm the correct type in the imported account first." : null)
    ?? (toYmd(account.contractDate) !== p.terms.contractDate ? "Agreement date does not match the imported contract date." : null)
    ?? (account.paymentAmountCents !== null && account.paymentAmountCents !== p.terms.paymentAmountCents ? "Imported regular payment differs from the signed terms." : null)
    ?? (account.paymentFrequency !== "UNKNOWN" && account.paymentFrequency !== p.terms.frequency ? "Imported frequency differs from the signed terms." : null) };
}

const STANDALONE_ENTRY = "STANDALONE_LEDGER_ENTRY";
export async function readStandaloneEntries(db: Db, org: string, openingId: string): Promise<StandaloneEntry[]> {
  const rows = await db.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: null, type: STANDALONE_ENTRY, after: { path: ["openingId"], equals: openingId } }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }] });
  return rows.map(row => { const entry = row.after as unknown as StandaloneEntry;
    return { id: row.id, type: entry.type, amountCents: entry.amountCents, effectiveDate: entry.effectiveDate, reference: entry.reference, evidence: entry.evidence, reversesTransactionId: entry.reversesTransactionId, postedAt: row.occurredAt.toISOString() };
  });
}

async function bridge(db: Db, org: string, account: Match, openingId: string, p: Prepared, latest: string | undefined, entries: StandaloneEntry[]) {
  const check = assessAttachment(openingId, p, account, latest);
  const result = (blocked: string | null, transactionMap: Record<string, string> = {}) => ({ ...check, blocked, transactionMap });
  if (check.blocked) return result(check.blocked);
  if (!account.servicingContract) return result(entries.length ? "This opening has recorded payment evidence. First create the same signed schedule in the imported account and import its exact payment history; no evidence may be silently discarded." : null);
  const existing = await db.servicingContract.findFirst({ where: { id: account.servicingContract.id, organizationId: org, accountId: account.id }, include: { schedules: { where: { version: 1 }, include: { installments: { orderBy: { number: "asc" } } } }, transactions: { orderBy: { id: "asc" } } } });
  const t = p.terms;
  if (!existing || existing.accountType !== p.accountType || existing.calcMethod !== t.calcMethod || existing.frequency !== t.frequency || toYmd(existing.contractDate) !== t.contractDate || toYmd(existing.firstDueDate) !== t.firstDueDate || existing.numberOfPayments !== t.numberOfPayments || existing.paymentAmountCents !== t.paymentAmountCents || existing.totalOfPaymentsCents !== t.totalOfPaymentsCents || existing.aprBasisPoints !== t.aprBasisPoints || existing.sideNoteCents !== t.sideNoteCents || (t.documented.amountFinanced && existing.amountFinancedCents !== t.amountFinancedCents) || (t.documented.cashPrice && existing.cashPriceCents !== t.cashPriceCents) || (t.documented.downPayment && existing.downPaymentCents !== t.downPaymentCents) || (t.documented.fees && existing.feesCents !== t.feesCents) || existing.schedules.length !== 1 || fingerprint(existing.schedules[0].installments.map(i => ({ number: i.number, dueDate: toYmd(i.dueDate), amountCents: i.amountCents, ...(i.principalCents !== null ? { principalCents: i.principalCents } : {}), ...(i.interestCents !== null ? { interestCents: i.interestCents } : {}) }))) !== fingerprint(p.installments)) return result("Existing servicing contract or original schedule differs. Reconcile the signed terms before attachment; no contract will be overwritten.");
  const matched = matchStandaloneHistory(entries, existing.transactions.map(i => ({ ...i, effectiveDate: toYmd(i.effectiveDate)! })));
  if (!matched) return result("Not all standalone entries match exact, unique imported transaction references, dates, amounts and return links. Import and verify the corresponding history before attempting attachment again.");
  return result(null, matched);
}

/** Manager workbench: never union these contracts with the DealerCenter portfolio. */
export async function getContractOpenings(actor: AuthenticatedUser | null, query: { customer?: string; vehicle?: string; customerId?: string; vehicleId?: string; openingId?: string; reference?: string; page?: number } = {}) {
  const { organizationId: org } = await collectionsAccess(actor, "APPROVE_MONEY");
  const customer = short(query.customer), vehicle = short(query.vehicle), reference = short(query.reference), openingId = short(query.openingId);
  const customerId = short(query.customerId), vehicleId = short(query.vehicleId);
  const page = Math.max(1, Math.min(100000, Math.floor(query.page || 1))), pageSize = 30;
  const [customers, vehicles, party, chosenCustomer, chosenVehicle, count, rows, selected, latest] = await Promise.all([
    customer ? prisma.customer.findMany({ where: { ...customerScope(org), OR: [{ displayName: { contains: customer, mode: "insensitive" } }, { customerNumber: { contains: customer, mode: "insensitive" } }] }, select: customerSelect, orderBy: [{ displayName: "asc" }, { id: "asc" }], take: 20 }) : [],
    vehicle ? prisma.vehicle.findMany({ where: { ...vehicleScope(org), OR: [{ vin: { contains: vehicle, mode: "insensitive" } }, { stockNumber: { contains: vehicle, mode: "insensitive" } }, { vehicleNumber: { contains: vehicle, mode: "insensitive" } }] }, select: vehicleSelect, orderBy: [{ stockNumber: "asc" }, { id: "asc" }], take: 20 }) : [],
    identity(prisma, org, customerId, vehicleId),
    customerId ? prisma.customer.findFirst({ where: { ...customerScope(org), id: customerId }, select: customerSelect }) : null,
    vehicleId ? prisma.vehicle.findFirst({ where: { ...vehicleScope(org), id: vehicleId }, select: vehicleSelect }) : null,
    prisma.collectionContractOpening.count({ where: { organizationId: org } }),
    prisma.collectionContractOpening.findMany({ where: { organizationId: org }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
    openingId ? prisma.collectionContractOpening.findFirst({ where: { organizationId: org, id: openingId } }) : null,
    latestReport(prisma, org)
  ]);
  const detail = selected ? saved(selected) : null;
  const entries = selected ? await readStandaloneEntries(prisma, org, selected.id) : [];
  const account = selected && selected.status === "OPEN" && reference ? await prisma.collectionAccount.findFirst({ where: { organizationId: org, externalAccountId: reference }, select: matchSelect }) : null;
  const comparison = account && detail && selected ? await bridge(prisma, org, account, selected.id, detail, latest?.id, entries) : null;
  const mappedVehicle = (v: Prisma.VehicleGetPayload<{ select: typeof vehicleSelect }>) => ({ ...v, label: vehicleLabel(v) });
  return { page, pageSize, count, customer, vehicle, customerId, vehicleId, reference, openingId, customers, vehicles: vehicles.map(mappedVehicle), identity: party, chosenCustomer, chosenVehicle: chosenVehicle ? mappedVehicle(chosenVehicle) : null,
    rows: rows.map(row => ({ id: row.id, reference: row.reference, identity: row.identity as unknown as OpeningIdentity, status: row.status, accountType: row.accountType, contractDate: toYmd(row.contractDate)!, createdAt: row.createdAt.toISOString() })),
    selected: selected && detail ? { id: selected.id, status: selected.status, attachedAccountId: selected.attachedAccountId, createdAt: selected.createdAt.toISOString(), createdByUserId: selected.createdByUserId, voidReason: selected.voidReason, entries, shadowState: replayLedger(detail.terms, detail.installments, entries, chicagoToday(), detail.policy.allocationOrder), ...detail } : null,
    candidate: account && comparison ? { id: account.id, version: account.version, reference: account.externalAccountId, customer: account.buyerNameRaw, vehicle: account.vehicleDescriptionRaw, ...comparison, hasContract: Boolean(account.servicingContract) } : null };
}

/** Preview and confirm use identical signed-term validation and a deterministic identity/policy fingerprint. */
export async function contractOpeningAction(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "APPROVE_MONEY"), org = access.organizationId;
  if (input.action === "PREVIEW") {
    const p = await prepare(prisma, org, input);
    return { ok: true as const, preview: p, confirmationHash: fingerprint(p) };
  }
  if (input.action !== "OPEN" && input.action !== "ATTACH" && input.action !== "VOID" && input.action !== "PAYMENT" && input.action !== "RETURN") throw new CollectionsError("Choose a supported contract-opening action.");
  if (input.confirmed !== true) throw new CollectionsError("Confirm that you have reviewed the signed agreement and the requested action.");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${org}`}))`;
    if (input.action === "OPEN") {
      await lockIdentity(tx, org, short(input.customerId), short(input.vehicleId));
      const p = await prepare(tx, org, input), hash = fingerprint(p);
      const referenceKey = contractReferenceKey(p.reference);
      const prior = await tx.collectionContractOpening.findUnique({ where: { organizationId_referenceKey: { organizationId: org, referenceKey } } });
      if (prior) {
        if (prior.confirmationHash === hash && input.confirmationHash === hash && prior.status !== "VOIDED") return { ok: true as const, openingId: prior.id, message: "This signed contract is already recorded." };
        throw new CollectionsError("This signed agreement reference has already been recorded. Review the existing opening, do not create a second one.", 409);
      }
      if (input.confirmationHash !== hash) throw new CollectionsError("The terms, customer, vehicle, or schedule settings changed after preview. Review the updated preview before opening.", 409);
      await assertShadowPostingOpen(tx, org, p.terms.contractDate);
      const existing = await findExistingImported(tx, org, p.identity);
      if (existing) throw new CollectionsError(`An open imported account already refers to this vehicle (${existing.externalAccountId}). Review its existing account and ledger instead.`, 409);
      if (await tx.collectionContractOpening.findFirst({ where: { organizationId: org, vehicleId: p.identity.vehicleId, status: "OPEN" }, select: { id: true } })) throw new CollectionsError("This vehicle already has an open standalone contract. Review or void that record before opening another.", 409);
      const row = await tx.collectionContractOpening.create({ data: {
        organizationId: org, customerId: p.identity.customerId, vehicleId: p.identity.vehicleId, reference: p.reference, referenceKey, signedEvidence: p.signedEvidence,
        accountType: p.accountType, contractDate: dateOnly(p.terms.contractDate), identity: json(p.identity), terms: json(p.terms), schedule: json(p.installments), schedulePolicy: json(p.policy), confirmationHash: hash, createdByUserId: access.actor.id
      } });
      await recordAccountEvent(tx, { organizationId: org, type: "STANDALONE_CONTRACT_OPENED", userId: access.actor.id, after: { openingId: row.id, confirmationHash: hash, reference: row.reference, customerId: row.customerId, vehicleId: row.vehicleId }, reason: p.signedEvidence });
      return { ok: true as const, openingId: row.id, message: "Independent signed contract and original schedule recorded. No authoritative balance or payment was changed." };
    }
    const openingId = short(input.openingId), row = await tx.collectionContractOpening.findFirst({ where: { organizationId: org, id: openingId } });
    if (!row) throw new CollectionsError("This contract opening is not available.", 404);
    const p = saved(row), entries = await readStandaloneEntries(tx, org, row.id);
    if (input.action === "PAYMENT" || input.action === "RETURN") {
      if (row.status !== "OPEN") throw new CollectionsError("Only open standalone contracts accept observed payment/return evidence.", 409);
      const entry = checked(() => prepareStandaloneEntry(input, p.terms.contractDate, chicagoToday(), entries));
      const existing = entries.find(e => e.type === entry.type && contractReferenceKey(e.reference) === contractReferenceKey(entry.reference));
      if (existing) {
        const rest = { type: existing.type, amountCents: existing.amountCents, effectiveDate: existing.effectiveDate, reference: existing.reference, evidence: existing.evidence, reversesTransactionId: existing.reversesTransactionId };
        // A matching source record is a retry, never another observed payment.
        if (fingerprint(rest) === fingerprint(entry)) return { ok: true as const, openingId: row.id, message: "This evidence entry was already recorded." };
        throw new CollectionsError("That source reference is already recorded for a different entry.", 409);
      }
      if (entry.reversesTransactionId && entries.some(e => e.reversesTransactionId === entry.reversesTransactionId)) throw new CollectionsError("That recorded payment was already returned.", 409);
      await assertShadowPostingOpen(tx, org, entry.effectiveDate);
      await tx.collectionAccountEvent.create({ data: { organizationId: org, accountId: null, type: STANDALONE_ENTRY, userId: access.actor.id, reason: entry.evidence, occurredAt: new Date(), after: json({ openingId: row.id, ...entry }) } });
      return { ok: true as const, openingId: row.id, message: "Observed evidence recorded in the standalone shadow ledger. No funds were received or returned by this console." };
    }
    const reason = checked(() => openingText(input.reason, "the evidence or correction reason", 5, 500));
    if (input.action === "VOID") {
      if (row.status === "VOIDED" && row.voidReason === reason) return { ok: true as const, openingId: row.id, message: "This opening was already voided." };
      if (entries.length) throw new CollectionsError("This opening contains payment history. Its evidence must be preserved and reconciled; it cannot be voided.", 409);
      if (row.status !== "OPEN") throw new CollectionsError("Only an unattached opening may be voided. Attached contracts must be corrected through their ledger workflow.", 409);
      await assertShadowPostingOpen(tx, org, p.terms.contractDate);
      await tx.collectionContractOpening.update({ where: { id: row.id }, data: { status: "VOIDED", voidedAt: new Date(), voidedByUserId: access.actor.id, voidReason: reason } });
      await recordAccountEvent(tx, { organizationId: org, type: "STANDALONE_CONTRACT_VOIDED", userId: access.actor.id, after: { openingId: row.id, confirmationHash: row.confirmationHash }, reason });
      return { ok: true as const, openingId: row.id, message: "Opening voided with its original signed record retained." };
    }
    const accountId = short(input.accountId);
    if (row.status === "ATTACHED" && row.attachedAccountId === accountId) return { ok: true as const, openingId: row.id, message: "This opening was already attached to the selected account." };
    if (row.status !== "OPEN" || !accountId || !Number.isInteger(input.accountVersion)) throw new CollectionsError("Refresh the opening and the imported account before attaching.", 409);
    await assertShadowPostingOpen(tx, org, p.terms.contractDate);
    await lockIdentity(tx, org, row.customerId, row.vehicleId);
    const currentIdentity = await identity(tx, org, row.customerId, row.vehicleId);
    if (!currentIdentity || fingerprint(currentIdentity) !== fingerprint(p.identity)) throw new CollectionsError("The canonical customer or vehicle changed after opening. Confirm corrections before attaching; the original signed evidence remains unchanged.", 409);
    await tx.$queryRaw`SELECT id FROM "CollectionAccount" WHERE id = ${accountId} AND "organizationId" = ${org} FOR NO KEY UPDATE`;
    const [account, latest] = await Promise.all([tx.collectionAccount.findFirst({ where: { id: accountId, organizationId: org }, select: matchSelect }), latestReport(tx, org)]);
    if (!account || !latest) throw new CollectionsError("Select an account from this company's committed import.", 404);
    if (account.version !== input.accountVersion) throw new CollectionsError("The imported account changed. Review it again before attaching.", 409);
    if (account.servicingContract) await tx.$queryRaw`SELECT id FROM "ServicingContract" WHERE id = ${account.servicingContract.id} AND "organizationId" = ${org} AND "accountId" = ${account.id} FOR UPDATE`;
    const check = await bridge(tx, org, account, row.id, p, latest.id, entries);
    if (check.blocked) throw new CollectionsError(check.blocked, 409);
    const t = p.terms;
    const contract = account.servicingContract ?? await tx.servicingContract.create({ data: { organizationId: org, accountId, accountType: p.accountType, calcMethod: t.calcMethod, cashPriceCents: t.cashPriceCents, downPaymentCents: t.downPaymentCents, sideNoteCents: t.sideNoteCents, feesCents: t.feesCents, amountFinancedCents: t.amountFinancedCents, totalOfPaymentsCents: t.totalOfPaymentsCents, aprBasisPoints: t.aprBasisPoints, paymentAmountCents: t.paymentAmountCents, frequency: t.frequency, numberOfPayments: t.numberOfPayments, firstDueDate: dateOnly(t.firstDueDate), contractDate: dateOnly(t.contractDate), source: "MANUAL", createdByUserId: access.actor.id } });
    if (!account.servicingContract) await tx.paymentSchedule.create({ data: { organizationId: org, contractId: contract.id, version: 1, effectiveDate: dateOnly(t.contractDate), reason: "Original signed schedule from standalone opening", createdByUserId: access.actor.id, approvedByUserId: access.actor.id, installments: { create: p.installments.map(i => ({ number: i.number, dueDate: dateOnly(i.dueDate), amountCents: i.amountCents, principalCents: i.principalCents ?? null, interestCents: i.interestCents ?? null })) } } });
    await tx.collectionAccount.update({ where: { id: account.id }, data: { customerId: p.identity.customerId, vehicleId: p.identity.vehicleId, suggestedCustomerId: null, version: { increment: 1 } } });
    await tx.collectionContractOpening.update({ where: { id: row.id }, data: { status: "ATTACHED", attachedAccountId: account.id, attachedAt: new Date(), attachedByUserId: access.actor.id } });
    await recordAccountEvent(tx, { organizationId: org, accountId: account.id, type: "STANDALONE_CONTRACT_ATTACHED", userId: access.actor.id, reason, after: { openingId: row.id, contractId: contract.id, confirmationHash: row.confirmationHash, importRunId: latest.id, matchEvidence: check.evidence, matchedStandaloneEntries: check.transactionMap } });
    return { ok: true as const, openingId: row.id, message: "Signed schedule attached to the imported account. Existing payment evidence was matched without reposting any funds. Continue financial reconciliation in the linked ledger." };
  }, { timeout: 30_000 });
}
