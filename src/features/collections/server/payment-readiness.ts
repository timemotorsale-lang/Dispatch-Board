import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { CollectionsError } from "../config/permissions";
import { isHistoryEvidence, isOpeningEvidence } from "../domain/financial-documents";
import { chicagoToday, toYmd } from "../domain/money-dates";
import type { CollectionsSettings } from "../domain/settings";
import { loadLedger, termsFrom } from "./ledger-service";


type Db = Prisma.TransactionClient;
export const PAYMENT_VERIFIED = "PAYMENT_OPENING_VERIFIED";
export const PAYMENT_POSTED = "PAYMENT_POSTING_ACKNOWLEDGMENT";

/** A manager checks the actual agreement and reconciled starting balance. No balance is created here. */
export async function paymentReadiness(db: Db, org: string, accountId: string, settings: CollectionsSettings, loaded?: Awaited<ReturnType<typeof loadLedger>>) {
  const contract = loaded?.contract ?? await db.servicingContract.findFirst({ where: { accountId, organizationId: org } });
  const blocked = (reason: string) => ({ ready: false, canVerify: false, reason, basis: null, balanceCents: null, asOf: null, snapshotId: null });
  if (!contract) return blocked("Set up the verified servicing contract first.");
  const ledger = loaded ?? await loadLedger(db, contract.id, settings);
  if (contract.status !== "ACTIVE" || ledger.state.paidOff || ledger.state.chargedOffCents) return blocked("This contract is not open for regular payments.");
  if (ledger.state.warnings.length || !ledger.schedule) return blocked("Resolve the servicing ledger warnings before applying a payment.");
  const events = await db.collectionAccountEvent.findMany({ where: { organizationId: org, accountId, type: PAYMENT_VERIFIED }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 1 });
  const prior = events[0]?.after as { basis?: string; snapshotId?: string } | null | undefined;
  const candidates = await db.collectionAccountSnapshot.findMany({ where: { organizationId: org, accountId, importRun: { status: "COMMITTED", errorCount: 0 }, ...(prior?.snapshotId ? { id: prior.snapshotId } : {}) }, orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1 });
  let snapshot = candidates[0];
  const inspect = (s: NonNullable<typeof snapshot>, preservePrior = false) => {
    const asOf = toYmd(s.asOfDate)!;
    const through = ledger.transactions.filter(t => toYmd(t.effectiveDate)! <= asOf);
    const imported = through.filter(t => t.source === "IMPORT");
    // Same-day new payments (and their reversals) are incremental, not part of the
    // verified opening. Other changes to that date invalidate the attestation.
    const entries = through.filter(t => !preservePrior || !(events[0] && t.postedAt > events[0].occurredAt && toYmd(t.effectiveDate) === asOf && t.source !== "IMPORT" && t.type !== "OPENING_BALANCE"));
    const basis = createHash("sha256").update(JSON.stringify({ contractId: contract.id, terms: termsFrom(contract), schedule: ledger.schedules.filter(v => !(preservePrior && events[0] && v.version > 1 && v.createdAt > events[0].occurredAt && (toYmd(v.effectiveDate) ?? chicagoToday(v.createdAt)) === asOf) && (toYmd(v.effectiveDate) ?? (v.version === 1 ? toYmd(contract.contractDate)! : chicagoToday(v.createdAt))) <= asOf).map(v => ({ id: v.id, installments: v.installments })), snapshot: s.id, balance: s.totalBalanceCents, entries: entries.map(t => ({ id: t.id, type: t.type, amount: t.amountCents, date: t.effectiveDate, source: t.source, reference: t.referenceNumber })).sort((a,b) => a.id.localeCompare(b.id)), allocationOrder: settings.ledger.allocationOrder })).digest("hex");
    return { asOf, through, imported, basis };
  };
  if (snapshot && prior?.basis === inspect(snapshot, true).basis) return { ready: true, canVerify: false, reason: "", basis: prior.basis, balanceCents: ledger.state.totalBalanceCents, asOf: toYmd(snapshot.asOfDate)!, snapshotId: snapshot.id };
  if (prior?.snapshotId) snapshot = (await db.collectionAccountSnapshot.findMany({ where: { organizationId: org, accountId, importRun: { status: "COMMITTED", errorCount: 0 } }, orderBy: [{ asOfDate: "desc" }, { createdAt: "desc" }], take: 1 }))[0];
  if (!snapshot || !toYmd(snapshot.asOfDate) || toYmd(snapshot.asOfDate)! > chicagoToday()) return blocked("Import and reconcile the opening balance first.");
  const { asOf, through, imported, basis } = inspect(snapshot);
  const evidence = imported.map(t => ({ ...t, effectiveDate: toYmd(t.effectiveDate)! }));
  if (!evidence.some(t => t.type === "OPENING_BALANCE" || ["PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT"].includes(t.type)) || evidence.some(t => !isHistoryEvidence(t) && !isOpeningEvidence(t))) return blocked("Import referenced transaction history or opening balances before verification.");
  // Include immutable source inputs and the original contract/schedule identity. Later
  // ordinary payment posts do not invalidate the starting balance, but changes to the imported basis do.
  const baseline = await loadLedger(db, contract.id, settings, asOf);
  if (new Set(evidence.filter(isHistoryEvidence).map(t => t.type + ":" + t.referenceNumber?.toLowerCase())).size !== evidence.filter(isHistoryEvidence).length || asOf < toYmd(contract.contractDate)! || evidence.some(t => t.effectiveDate < toYmd(contract.contractDate)!) || through.length !== imported.length || baseline.state.warnings.length || baseline.state.totalBalanceCents !== snapshot.totalBalanceCents) return blocked("Reconcile the opening balance to the source report before verification.");
  return { ready: false, canVerify: true, reason: "Manager verification of signed terms and opening balance required.", basis, balanceCents: baseline.state.totalBalanceCents, asOf, snapshotId: snapshot.id };
}
export async function requirePaymentReadiness(db: Db, org: string, accountId: string, settings: CollectionsSettings) {
  const readiness = await paymentReadiness(db, org, accountId, settings);
  if (!readiness.ready) throw new CollectionsError(readiness.reason, 409);
  return readiness;
}
