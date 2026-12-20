import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { completionBalanceReasons, completionReviewInput, completionReviewStatus, completionReviewTip, readCompletionReview, type CompletionSource, type SavedCompletionReview } from "../domain/contract-completion";
import { balanceBlockReasons, type DocumentTransaction } from "../domain/financial-documents";
import { replayLedger } from "../domain/ledger";
import { chicagoToday, toYmd } from "../domain/money-dates";
import { prepareStandaloneDocuments } from "../domain/standalone-documents";
import { collectionsAccess } from "./access";
import { readStandaloneEntries, saved } from "./contract-opening";
import { loadLedger, lockLedgerContract } from "./ledger-service";
import { loadCollectionsSettings } from "./settings-store";
import { loadStandaloneClose } from "./standalone-close-service";
import { collidingNativeReferenceIds, loadNativeReferences } from "./source-evidence";

type Db = Prisma.TransactionClient;
const EVENT = "SHADOW_CONTRACT_COMPLETION_REVIEW";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const short = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 120) : "";
const sameOrg = (org: string, id: string) => ({ organizationId: org, id });

async function importedAssessment(db: Db, org: string, id: string, today: string, lock: boolean) {
  const account = await db.collectionAccount.findFirst({ where: sameOrg(org, id), include: {
    servicingContract: true,
    flags: { where: { organizationId: org, clearedAt: null, type: { in: ["BANKRUPTCY", "DECEASED", "DISPUTE", "ATTORNEY_REPRESENTED", "DO_NOT_REPO_REVIEW_HOLD"] } }, select: { id: true, type: true }, orderBy: { id: "asc" } },
    reportedPayments: { where: { organizationId: org, status: { in: ["PENDING_CONFIRMATION", "NOT_FOUND"] } }, select: { id: true, status: true }, orderBy: { id: "asc" } },
    chargeOffs: { where: { organizationId: org, status: { in: ["REQUESTED", "APPROVED"] } }, select: { id: true, status: true }, orderBy: { id: "asc" } },
    adjustments: { where: { organizationId: org, status: { in: ["PENDING_APPROVAL", "APPROVED", "POSTED_IN_DMS", "NOT_FOUND_IN_IMPORT"] } }, select: { id: true, status: true }, orderBy: { id: "asc" } }
  } });
  if (!account) throw new CollectionsError("This imported account is not available.", 404);
  const contract = account.servicingContract?.organizationId === org ? account.servicingContract : null;
  if (contract && lock) await lockLedgerContract(db, { organizationId: org, accountId: id, contractId: contract.id });
  const settings = await loadCollectionsSettings(org, db);
  const latest = await db.collectionsImportRun.findFirst({ where: { organizationId: org, status: "COMMITTED", profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, asOfDate: true, errorCount: true } });
  const snapshot = latest ? await db.collectionAccountSnapshot.findFirst({ where: { organizationId: org, accountId: id, importRunId: latest.id }, select: { id: true, asOfDate: true, totalBalanceCents: true, amountDueCents: true, daysPastDue: true, lateCents: true } }) : null;
  const ledger = contract ? await loadLedger(db, contract.id, settings, today) : null;
  const state = ledger?.state ?? null;
  const transactions: DocumentTransaction[] = (ledger?.transactions ?? []).map(t => ({ id: t.id, type: t.type, amountCents: t.amountCents, effectiveDate: toYmd(t.effectiveDate)!, source: t.source, referenceNumber: t.referenceNumber, idempotencyKey: t.idempotencyKey, reversesTransactionId: t.reversesTransactionId }));
  const date = toYmd(latest?.asOfDate) ?? null;
  const reasons = balanceBlockReasons({ snapshot: snapshot && toYmd(snapshot.asOfDate) === date ? { ...snapshot, lateFeesCents: snapshot.lateCents } : null, state, transactions, reportDate: date, reportHasErrors: Boolean(latest?.errorCount), contractDate: toYmd(contract?.contractDate) ?? null, mustBeCurrent: true, today });
  reasons.push(...completionBalanceReasons(state, transactions, today));
  if (!ledger?.schedule || ledger.transactions.some(t => t.organizationId !== org || t.accountId !== id) || ledger.schedules.some(s => s.organizationId !== org)) reasons.push("Original terms, schedule or ledger ownership require reconciliation.");
  if (snapshot && [snapshot.totalBalanceCents, snapshot.amountDueCents, snapshot.daysPastDue, snapshot.lateCents].some(n => n !== 0)) reasons.push("The authoritative DealerCenter report must show exact zero balances and amounts due.");
  if (!latest || account.lastImportRunId !== latest.id || account.missingFromImportAt || account.closedStatus || account.archivedAt) reasons.push("The imported account must be open and present in the current report. A missing account is not evidence of payoff.");
  if (!account.customerId || !account.vehicleId) reasons.push("Link the imported account to the correct customer and vehicle before reviewing completion.");
  if (transactions.some(t => t.type === "OPENING_BALANCE" || /^(open:|open-late:|open-other:)/.test(t.idempotencyKey ?? ""))) reasons.push("An opening-balance reconstruction does not establish complete payment history. Obtain full source history before reviewing paid-in-full.");
  if (transactions.length && transactions.some(t => t.referenceNumber && !t.referenceNumber.trim())) reasons.push("A payment reference is missing or malformed.");
  const collisions = transactions.length ? collidingNativeReferenceIds(await loadNativeReferences(db, org)) : new Set<string>();
  if (transactions.some(t => collisions.has(t.id))) reasons.push("A transaction reference is shared by multiple accounts. Resolve source ambiguity before completion.");
  if (account.flags.length || ["BANKRUPTCY_FROZEN", "REPO_REVIEW", "REPO_ASSIGNED", "REPOSSESSED", "STARTER_DISABLED", "PAID_OFF", "CLOSED"].includes(account.status)) reasons.push("Resolve account restrictions and any recovery workflow independently before reviewing completion.");
  if (account.reportedPayments.length || account.chargeOffs.length || account.adjustments.length) reasons.push("Resolve outstanding reported payments, charge-offs and adjustment decisions first.");
  const basis = { today, account: { id, version: account.version, customerId: account.customerId, vehicleId: account.vehicleId, status: account.status, closedStatus: account.closedStatus, flags: account.flags, reportedPayments: account.reportedPayments, chargeOffs: account.chargeOffs, adjustments: account.adjustments }, latest, snapshot, contract, schedules: ledger?.schedules, transactions: ledger?.transactions, allocationOrder: settings.ledger.allocationOrder, state };
  return { reference: account.externalAccountId, customer: account.buyerNameRaw, vehicle: account.vehicleDescriptionRaw ?? "", state, sourceBalanceCents: snapshot?.totalBalanceCents ?? null, reportDate: date, paymentCount: transactions.filter(t => ["PAYMENT", "PAYOFF"].includes(t.type)).length, reasons: [...new Set(reasons)], basis, returnTo: `/collections/accounts/${encodeURIComponent(id)}?view=ledger`, unmatchedDates: [] as string[] };
}

async function standaloneAssessment(db: Db, org: string, id: string, today: string) {
  const row = await db.collectionContractOpening.findFirst({ where: sameOrg(org, id) });
  if (!row) throw new CollectionsError("This standalone contract is not available.", 404);
  const agreement = saved(row), entries = await readStandaloneEntries(db, org, id);
  const document = prepareStandaloneDocuments(agreement.terms, agreement.installments, agreement.policy, entries, today, today.slice(0, 7));
  const state = document.payoff ? replayLedger(agreement.terms, agreement.installments, entries, today, agreement.policy.allocationOrder) : null;
  const reasons = [...document.payoffReasons, ...completionBalanceReasons(state, entries, today)];
  if (row.status !== "OPEN" || row.attachedAccountId) reasons.push("Only unattached open standalone contracts can be reviewed here. Use the linked imported account after attachment.");
  if (agreement.identity.customerId !== row.customerId || agreement.identity.vehicleId !== row.vehicleId) reasons.push("Signed identity does not match the contract record.");
  const or: Prisma.CollectionAccountWhereInput[] = [{ vehicleId: row.vehicleId }];
  if (agreement.identity.vin) or.push({ vin: { equals: agreement.identity.vin, mode: "insensitive" } });
  if (agreement.identity.stockNumber) or.push({ stockNumberRaw: { equals: agreement.identity.stockNumber, mode: "insensitive" } });
  const overlap = await db.collectionAccount.findFirst({ where: { organizationId: org, closedStatus: null, archivedAt: null, OR: or }, select: { id: true } });
  if (overlap) reasons.push("An open imported account may refer to the same vehicle. Resolve the overlap before completion.");
  const coverage: { date: string; fingerprint: string; id: string | null; matched: boolean }[] = [];
  // The per-day register checks exact payments and returns, not only a net total.
  if (!reasons.length) {
    const dates = [...new Set(entries.map(e => e.effectiveDate))].sort();
    if (dates.length > 120) reasons.push("This history exceeds the 120-day completion review capacity. Arrange an audited extended-history review; no partial match is accepted.");
    else for (const date of dates) {
      const day = await loadStandaloneClose(db, org, date);
      const own = new Set(day.openRows.filter(r => r.openingId === id).map(r => r.id));
      const matched = !day.stale && !day.issues.length && day.latest?.status === "MATCHED" && entries.filter(e => e.effectiveDate === date).every(e => own.has(e.id));
      coverage.push({ date, fingerprint: day.fingerprint, id: day.latest?.id ?? null, matched });
    }
    const pending = coverage.filter(c => !c.matched);
    if (pending.length) reasons.push(`${pending.length} payment/return business dates lack a current matched standalone evidence review.`);
  }
  const basis = { today, openingId: id, confirmationHash: row.confirmationHash, status: row.status, linkedAccount: row.attachedAccountId, entries, overlap, coverage, state };
  return { reference: agreement.reference, customer: agreement.identity.customerName, vehicle: agreement.identity.vehicleLabel, state, sourceBalanceCents: null, reportDate: null, paymentCount: entries.filter(e => e.type === "PAYMENT").length, reasons: [...new Set(reasons)], basis, returnTo: `/collections/openings?openingId=${encodeURIComponent(id)}`, unmatchedDates: coverage.filter(c => !c.matched).map(c => c.date) };
}

const keyFor = (source: CompletionSource, id: string) => `${source}:${id}`;
async function prepare(db: Db, org: string, source: CompletionSource, id: string, lock: boolean) {
  const today = chicagoToday();
  const result = source === "IMPORTED" ? await importedAssessment(db, org, id, today, lock) : await standaloneAssessment(db, org, id, today);
  const fingerprint = hash({ version: 1, source, subjectId: id, basis: result.basis, reasons: result.reasons });
  const { basis: _unused, ...visible } = result;
  void _unused;
  const records = await db.collectionAccountEvent.findMany({ where: { organizationId: org, accountId: source === "IMPORTED" ? id : null, type: EVENT, reason: keyFor(source, id) }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 101, select: { id: true, occurredAt: true, userId: true, after: true } });
  if (records.length > 100) throw new CollectionsError("Completion history exceeds this worksheet's review capacity.", 409);
  const history: SavedCompletionReview[] = records.map(e => {
    const r = readCompletionReview(e.after, source, id);
    if (!r) throw new CollectionsError("A completion audit record is unreadable.", 409);
    return { ...r, id: e.id, recordedBy: e.userId, recordedAt: e.occurredAt.toISOString() };
  });
  let latest: SavedCompletionReview | null;
  try { latest = completionReviewTip(history); } catch { throw new CollectionsError("Completion review history is inconsistent; contact an administrator.", 409); }
  return { ...visible, source, id, today, fingerprint, history, latest, status: completionReviewStatus(visible.reasons, fingerprint, latest) };
}

export async function getContractCompletion(actor: AuthenticatedUser | null, query: { source?: string; id?: string; search?: string; page?: number } = {}) {
  await collectionsAccess(actor, "APPROVE_MONEY");
  const source: CompletionSource = query.source === "STANDALONE" ? "STANDALONE" : "IMPORTED", search = short(query.search), id = short(query.id);
  const requestedPage = Number.isSafeInteger(query.page) ? Math.max(1, Math.min(100000, query.page!)) : 1, size = 30;
  return prisma.$transaction(async db => {
    const { organizationId: org } = await collectionsAccess(actor, "APPROVE_MONEY", db);
    const importedWhere: Prisma.CollectionAccountWhereInput = { organizationId: org, archivedAt: null, closedStatus: null, ...(search ? { OR: [{ buyerNameRaw: { contains: search, mode: "insensitive" } }, { externalAccountId: { contains: search, mode: "insensitive" } }] } : { totalBalanceCents: 0 }) };
    const standaloneWhere = { organizationId: org, status: "OPEN" as const, ...(search ? { reference: { contains: search, mode: "insensitive" as const } } : {}) };
    const count = source === "IMPORTED" ? await db.collectionAccount.count({ where: importedWhere }) : await db.collectionContractOpening.count({ where: standaloneWhere });
    const pages = Math.max(1, Math.ceil(count / size)), page = Math.min(pages, requestedPage);
    const rows = source === "IMPORTED"
      ? (await db.collectionAccount.findMany({ where: importedWhere, select: { id: true, externalAccountId: true, buyerNameRaw: true, totalBalanceCents: true }, orderBy: [{ buyerNameRaw: "asc" }, { id: "asc" }], skip: (page - 1) * size, take: size })).map(r => ({ id: r.id, reference: r.externalAccountId, customer: r.buyerNameRaw, balanceCents: r.totalBalanceCents as number | null }))
      : (await db.collectionContractOpening.findMany({ where: standaloneWhere, select: { id: true, reference: true, identity: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * size, take: size })).map(r => ({ id: r.id, reference: r.reference, customer: (r.identity as { customerName?: string } | null)?.customerName ?? "Unknown customer", balanceCents: null as number | null }));
    const selected = id ? await prepare(db, org, source, id, false) : null;
    return { source, search, id, rows, count, page, pages, selected };
  }, { isolationLevel: "RepeatableRead", timeout: 60_000 });
}

export async function saveContractCompletion(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  await collectionsAccess(actor, "APPROVE_MONEY");
  const id = short(input.id), source = input.source;
  if (!id || (source !== "IMPORTED" && source !== "STANDALONE")) throw new CollectionsError("Choose a contract for review.");
  let payload: ReturnType<typeof completionReviewInput>;
  try { payload = completionReviewInput(input, source, id); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid review."); }
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db), org = access.organizationId;
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${org}`}))`;
    const data = await prepare(db, org, source, id, true), latest = data.latest;
    if (payload.fingerprint !== data.fingerprint) throw new CollectionsError("Contract evidence changed. Refresh and review the current worksheet.", 409);
    if (latest?.recordedBy === access.actor.id && latest.previousId === payload.previousId && latest.fingerprint === payload.fingerprint && latest.action === payload.action && latest.agreementEvidence === payload.agreementEvidence && latest.settlementEvidence === payload.settlementEvidence && latest.reason === payload.reason) return { ok: true, duplicate: true, message: "This completion review was already recorded." };
    if ((latest?.id ?? null) !== payload.previousId) throw new CollectionsError("Another manager reviewed this contract. Refresh before saving.", 409);
    if (payload.action === "REVIEW" && data.reasons.length) throw new CollectionsError("Resolve all completion blockers before recording a review.", 409);
    if (payload.action === "WITHDRAW" && latest?.action !== "REVIEW") throw new CollectionsError("There is no completion review to withdraw.", 409);
    const event = await db.collectionAccountEvent.create({ data: { organizationId: org, accountId: source === "IMPORTED" ? id : null, userId: access.actor.id, type: EVENT, reason: keyFor(source, id), occurredAt: new Date(Math.max(Date.now(), latest ? Date.parse(latest.recordedAt) + 1 : 0)), after: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue } });
    return { ok: true, duplicate: false, reviewId: event.id, message: payload.action === "REVIEW" ? "Internal paid-in-full evidence review recorded. No account, title, GPS or official financial status was changed." : "Internal review withdrawn. Existing financial records are unchanged." };
  }, { timeout: 60_000 });
}
