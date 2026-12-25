"use client";

import Link from "next/link";
import { useState } from "react";
import { allocationLabel } from "../domain/ledger";
import { formatCents } from "../domain/money-dates";
import { PAYMENT_TENDERS, postingAmounts, type PaymentPosting } from "../domain/payment-posting";
import type { getAccountLedger } from "../server/ledger-service";
import { formValues, useAccountAction } from "./account-workspace";
import styles from "./collections.module.css";
import paymentStyles from "./account-payment.module.css";

export const printHref = (accountId: string, id: string) => `/api/collections/accounts/${encodeURIComponent(accountId)}/payment-acknowledgment?transactionId=${encodeURIComponent(id)}`;

export function PostedPaymentSummary({ accountId, posting: p, reversed = false }: { accountId: string; posting: PaymentPosting; reversed?: boolean }) {
  const amounts = postingAmounts(p);
  return <section className={paymentStyles.context} aria-label="Payment posting acknowledgment">
    <h3>{reversed ? "Payment reversed" : "Payment recorded"} · {formatCents(p.amountCents)}</h3>
    <p>{PAYMENT_TENDERS[p.tender].label} · {p.date} · Receipt {p.receiptNumber ?? p.reference}</p>
    <dl className={paymentStyles.breakdown}>
      {[["Balance before", p.beforeCents], ["Credit allocated", amounts.appliedCents], ["Principal applied", p.contractKind === "FIXED_PAYMENT" ? "Not separately calculated" : p.split.filter(a => a.bucket === "PRINCIPAL").reduce((n,a) => n+a.amountCents,0)], ["Interest applied", p.split.filter(a => a.bucket === "INTEREST").reduce((n,a) => n+a.amountCents,0)], ["Fees applied", p.split.filter(a => a.bucket === "FEE" || a.bucket === "LATE_FEE").reduce((n,a) => n+a.amountCents,0)], ["Installments applied", p.split.filter(a => a.bucket === "INSTALLMENT").reduce((n,a) => n+a.amountCents,0)], ["Unapplied funds", amounts.unappliedCents], ["Balance reduction", amounts.balanceReductionCents], ["Balance after", p.afterCents], ["Amount due after", p.afterDueCents]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{typeof value === "number" ? formatCents(value) : value}</dd></div>)}
    </dl>
    {p.split.length > 0 && <details><summary>Allocation breakdown</summary><ul>{p.split.map((a, i) => <li key={i}>{allocationLabel(a)}: {formatCents(a.amountCents)}</li>)}</ul></details>}
    <p className={paymentStyles.source}>Calculated servicing ledger at posting ({p.asOf}). Not a settlement receipt or payoff.{reversed ? " A subsequent reversal exists." : ""}</p>
    <a className={styles.button} href={printHref(accountId, p.transactionId)} target="_blank" rel="noopener">Print acknowledgment / PDF</a>
  </section>;
}

export type ReceivablePayment = { id: string; amountCents: number; paidDate: string | null; referenceNumber?: string | null; receiptNumber?: string | null; status: string; received?: boolean; tender?: string | null; appliedTransactionId?: string | null };
export function PaymentPostingPanel({ accountId, ledger, onSetup, receipts = [] }: { accountId: string; ledger?: Awaited<ReturnType<typeof getAccountLedger>>; onSetup?: () => void; receipts?: ReceivablePayment[] }) {
  const { busy, run, feedback } = useAccountAction(accountId);
  const [posting, setPosting] = useState<PaymentPosting | null>(null);
  const available = receipts.filter(r => r.received && r.referenceNumber && !r.appliedTransactionId && ["PENDING_CONFIRMATION", "NOT_FOUND"].includes(r.status));
  const readiness = ledger?.readiness;
  const last = posting ?? ledger?.postings?.[0];
  return <>
    <h3>Apply payment to balance</h3>
    {feedback}
    {last && <PostedPaymentSummary accountId={accountId} posting={last} reversed={Boolean(ledger?.contract && ledger.transactions.some(t => t.id === last.transactionId && t.reversed))} />}
    {!readiness?.ready ? <div className={paymentStyles.context}>
      <strong>Balance verification required to apply credit</strong><p>{readiness?.reason ?? "Verified servicing contract and opening balance required."}</p>
      {ledger?.canPost && readiness?.canVerify ? <form className={styles.form} onSubmit={event => { const v = formValues(event); void run("VERIFY_PAYMENT_OPENING", { ...v, confirmed: v.confirmed === "on", basis: readiness.basis }); }}>
        <p className={styles.wide}>Reconciled starting balance: {formatCents(readiness.balanceCents)} · {readiness.asOf}</p>
        <label>Signed contract reference<input name="contractReference" required maxLength={150} /></label>
        <label>Opening balance evidence reference<input name="balanceReference" required maxLength={150} /></label>
        <label className={styles.wide}><input name="confirmed" type="checkbox" required /> I compared the signed terms and opening balance to actual source records.</label>
        <button className={styles.primary} disabled={busy}>Verify payment setup</button>
      </form> : <div className={styles.actions}>{onSetup && <button type="button" onClick={onSetup}>Review contract</button>}<Link href="/collections/reconciliation">Reconcile opening balance</Link></div>}
    </div> : !ledger?.canPost ? <p className={styles.muted}>Payment posting requires a Collections manager.</p> : <>
      <p className={paymentStyles.source}>Apply a received payment using the contract&apos;s allocation rules. Principal, interest, fees and any unapplied amount are shown after posting.</p>
      {available.length ? <form className={styles.form} onSubmit={async event => {
        const v = formValues(event);
        const result = await run("APPLY_REPORTED_PAYMENT", { ...v, confirmed: v.confirmed === "on" });
        if (result?.posting) setPosting(result.posting);
      }}>
        <label className={styles.wide}>Received payment<select name="reportedPaymentId" required defaultValue=""><option value="" disabled>Select payment</option>{available.map(r => <option key={r.id} value={r.id}>{formatCents(r.amountCents)} · {r.paidDate} · {r.receiptNumber ?? r.referenceNumber}</option>)}</select></label>
        <label className={styles.wide}><input name="confirmed" type="checkbox" required /> Confirm funds were received and are not included in the verified opening balance.</label>
        <button className={styles.primary} disabled={busy}>Apply payment</button>
      </form> : <p className={styles.muted}>No received payments waiting for application.</p>}
    </>}
    {ledger?.postings && ledger.postings.length > 0 && <details><summary>Recorded payments ({ledger.postings.length})</summary><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Date</th><th>Method</th><th>Amount</th><th>Reference</th><th>Status</th><th>Print</th></tr></thead><tbody>{ledger.postings.map(p => <tr key={p.transactionId}><td>{p.date}</td><td>{PAYMENT_TENDERS[p.tender].label}</td><td>{formatCents(p.amountCents)}</td><td>{p.reference}</td><td>{ledger.contract && ledger.transactions.some(t => t.id === p.transactionId && t.reversed) ? "Reversed" : "Recorded"}</td><td><a href={printHref(accountId, p.transactionId)} target="_blank" rel="noopener">PDF</a></td></tr>)}</tbody></table></div></details>}
  </>;
}
