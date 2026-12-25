import { contractReferenceKey, type OpeningTerms, type OpeningSchedule, type StandaloneEntry } from "./contract-opening";
import { statementOpeningDate, statementPeriod } from "./financial-documents";
import { replayLedger, type Installment, type LedgerState } from "./ledger";
import { formatCents, parseBusinessDate } from "./money-dates";

export const STANDALONE_NOTICE = "UNRECONCILED SHADOW EVIDENCE - NOT AN OFFICIAL STATEMENT, PAYOFF OR RECEIPT. Do not send, take payment or release title. The existing financial source remains authoritative during parallel testing.";
export const STANDALONE_DOCUMENT_KINDS = ["STATEMENT", "PAYOFF_REVIEW", "PAYMENT_EVIDENCE", "RETURN_EVIDENCE"] as const;
export type StandaloneDocumentKind = (typeof STANDALONE_DOCUMENT_KINDS)[number];
export type StandaloneDocument = { kind: StandaloneDocumentKind; title: string; asOf: string; lines: string[]; basis: Record<string, unknown> };

function evidenceProblems(entries: StandaloneEntry[], contractDate: string, today: string) {
  const references = new Set<string>(), payments = new Map(entries.filter(e => e.type === "PAYMENT").map(e => [e.id, e])), returned = new Set<string>();
  if (new Set(entries.map(e => e.id)).size !== entries.length) return ["Evidence IDs are ambiguous."];
  for (const e of entries) {
    if (typeof e.id !== "string" || !e.id || typeof e.reference !== "string" || typeof e.evidence !== "string" || typeof e.effectiveDate !== "string" || typeof e.postedAt !== "string" || !Number.isFinite(Date.parse(e.postedAt))) return ["Recorded evidence has incomplete source information. Resolve it before generating documents."];
    const key = `${e.type}:${contractReferenceKey(e.reference)}`;
    if (!["PAYMENT", "RETURNED_PAYMENT"].includes(e.type) || !Number.isSafeInteger(e.amountCents) || e.amountCents <= 0 || parseBusinessDate(e.effectiveDate) !== e.effectiveDate || e.effectiveDate < contractDate || e.effectiveDate > today || e.reference.trim().length < 2 || e.evidence.trim().length < 5 || references.has(key)) return ["Recorded evidence is invalid or contains ambiguous references. Resolve it before generating documents."];
    references.add(key);
    if (e.type === "PAYMENT" && e.reversesTransactionId) return ["Payment evidence has an unexpected return link."];
    if (e.type === "RETURNED_PAYMENT") {
      const payment = payments.get(e.reversesTransactionId ?? "");
      if (!payment || returned.has(payment.id) || payment.amountCents !== e.amountCents || payment.effectiveDate > e.effectiveDate) return ["A return does not identify one original payment exactly."];
      returned.add(payment.id);
    }
  }
  return [];
}

const ledgerProblems = (state: LedgerState) => [...state.warnings, ...(state.unappliedCents ? ["Unapplied funds require financial review before generating a balance document."] : [])];
const amount = (state: LedgerState) => formatCents(state.totalBalanceCents);

/** Internal documentary copies only. No financial source comparison or settlement is inferred. */
export function prepareStandaloneDocuments(terms: OpeningTerms, installments: Installment[], policy: OpeningSchedule["policy"], entries: StandaloneEntry[], today: string, month: string) {
  const period = statementPeriod(month, today);
  if (!period) throw new Error("Choose a current or earlier review month.");
  const problems = evidenceProblems(entries, terms.contractDate, today);
  const replay = (date: string) => replayLedger(terms, installments, entries, date, policy.allocationOrder);
  const inPeriod = entries.filter(e => typeof e.effectiveDate === "string" && e.effectiveDate >= period.start && e.effectiveDate <= period.end).sort((a,b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)) || String(a.postedAt).localeCompare(String(b.postedAt)) || String(a.id).localeCompare(String(b.id)));
  const current = problems.length ? null : replay(today);
  const closing = problems.length || terms.contractDate > period.end ? null : replay(period.end);
  const openingDate = statementOpeningDate(period.start, terms.contractDate);
  const opening = closing && openingDate ? replay(openingDate) : null;
  const statementReasons = [...problems, ...(!closing && terms.contractDate > period.end ? ["The contract did not exist in this period."] : []), ...(closing ? ledgerProblems(closing) : []), ...(opening ? ledgerProblems(opening) : [])];
  const payoffReasons = [...problems, ...(current ? ledgerProblems(current) : [])];
  const statement: StandaloneDocument | null = closing && !statementReasons.length ? {
    kind: "STATEMENT", title: "Standalone shadow statement review", asOf: period.end,
    lines: [`Period ${period.start} through ${period.end}.`, `Opening calculated amount: ${opening ? amount(opening) : formatCents(0)}${openingDate ? ` as of ${openingDate}` : " (before contract origination)"}.`, ...(!openingDate ? [`Calculated amount at origination before recorded payments: ${amount(replayLedger(terms, installments, [], terms.contractDate, policy.allocationOrder))}.`] : []), `Closing calculated amount: ${amount(closing)}.`, `Calculated past due: ${formatCents(closing.pastDueCents)}; ${closing.daysPastDue} days.`, `Recorded payment/return evidence (${inPeriod.length}):`, ...inPeriod.map(e => `${e.effectiveDate} | ${e.type === "PAYMENT" ? "Payment" : "Return"} | ${formatCents(e.amountCents)} | Ref ${e.reference}${closing.reversed.includes(e.id) ? " | returned by period end" : ""}${e.reversesTransactionId ? ` | original payment ${entries.find(x => x.id === e.reversesTransactionId)?.reference}` : ""}`), "Calculated from signed schedule and observed evidence only. Missing payment history is possible; this is not proof of completeness or a payment demand."],
    basis: { month, openingDate, closingCents: closing.totalBalanceCents, entryIds: inPeriod.map(e => e.id) }
  } : null;
  const payoff: StandaloneDocument | null = current && !payoffReasons.length ? {
    kind: "PAYOFF_REVIEW", title: "Remaining balance review", asOf: today,
    lines: [`Calculated outstanding amount: ${amount(current)} as of ${today}.`, `Contract balance: ${formatCents(current.contractBalanceCents)}; side note: ${formatCents(current.sideNoteCents)}; ledger fees: ${formatCents(current.feesCents)}; ledger late fees: ${formatCents(current.lateFeesCents)}.`, ...(terms.calcMethod === "SIMPLE_INTEREST" ? [`Principal: ${formatCents(current.principalCents)}; calculated accrued interest: ${formatCents(current.accruedInterestCents)}.`] : []), "Not a binding good-through payoff; contract-specific discounts, taxes, penalties and other charges may differ. Signed fee disclosures are not extra posted ledger charges. Verify the official amount against the authoritative financial record; this document cannot change contract or title status."], basis: { totalBalanceCents: current.totalBalanceCents }
  } : null;
  const receipts = inPeriod.map(e => {
    const target = entries.find(p => p.id === e.reversesTransactionId);
    const reason = problems[0] ?? (e.type === "PAYMENT" && entries.some(r => r.reversesTransactionId === e.id) ? "A return is recorded against this payment. Review the return evidence instead." : null);
    const document: StandaloneDocument | null = reason ? null : {
      kind: e.type === "PAYMENT" ? "PAYMENT_EVIDENCE" : "RETURN_EVIDENCE", title: e.type === "PAYMENT" ? "Observed payment evidence" : "Observed return evidence", asOf: e.effectiveDate,
      lines: [`Evidence date: ${e.effectiveDate}. Observed amount: ${formatCents(e.amountCents)}.`, `Source reference: ${e.reference}.`, `Recorded evidence location: ${e.evidence}.`, ...(target ? [`Original payment: ${target.effectiveDate} | ${target.reference} | ${formatCents(target.amountCents)}.`] : []), "The console records documentary evidence only and has not processed, received, settled or returned funds. Obtain an official receipt from the financial source."],
      basis: { entryId: e.id, type: e.type, reference: e.reference, amountCents: e.amountCents, effectiveDate: e.effectiveDate, reversesTransactionId: e.reversesTransactionId }
    };
    return { id: e.id, type: e.type, date: e.effectiveDate, amountCents: e.amountCents, reference: e.reference, reason, document };
  });
  return { period, statement, payoff, statementReasons, payoffReasons, receipts, statementBalanceCents: statement ? closing!.totalBalanceCents : null, payoffBalanceCents: payoff ? current!.totalBalanceCents : null };
}
