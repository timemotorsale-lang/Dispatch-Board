import { formatDay } from "../domain/account-ref";
import { formatCents } from "../domain/money-dates";
import type { getAccountLedger } from "../server/ledger-service";
import { label } from "./client-api";
import Link from "next/link";
import wb from "./account-workbench.module.css";
import styles from "./collections.module.css";

type Report = { id: string; amountCents: number; paidDate: string | null; status: string; method: string | null };

/** Two separate evidence streams; no inferred payment totals or timeliness. */
export function AccountPaymentEvidence({ ledger, reports, onLedger, onReports, financialHref, libraryHref }: {
  ledger: Awaited<ReturnType<typeof getAccountLedger>>; reports: readonly Report[]; onLedger: () => void; onReports: () => void; financialHref?: string; libraryHref?: string;
}) {
  // The service returns ascending effective date, posted time, then ID. Walk
  // backwards without sorting or copying the full ledger, excluding future entries.
  const entries = [];
  if (ledger.contract) {
    for (let i = ledger.transactions.length - 1; i >= 0 && entries.length < 4; i--) {
      const t = ledger.transactions[i];
      if (t.effectiveDate && t.effectiveDate <= ledger.state.asOf && ["PAYMENT", "SIDE_NOTE_PAYMENT", "PAYOFF", "PAYMENT_REVERSAL", "RETURNED_PAYMENT"].includes(t.type)) entries.push(t);
    }
  }
  return <section className={styles.panel} aria-labelledby="payment-evidence-h">
    <h2 id="payment-evidence-h">Recent payment evidence</h2>
    <h3>Local ledger entries</h3>
    {!ledger.contract ? <p className={styles.muted}>No servicing contract; local payment history is unavailable.</p> : entries.length ? <div className={styles.tableWrap}><table className={styles.table}>
      <thead><tr><th>Effective date</th><th>Entry</th><th>Amount</th><th>State / source</th></tr></thead>
      <tbody>{entries.map(t => <tr key={t.id}><td>{formatDay(t.effectiveDate)}</td><td>{label(t.type)}</td><td>{formatCents(t.amountCents)}</td><td>{t.reversed ? "Reversed" : label(t.source)}</td></tr>)}</tbody>
    </table></div> : <p className={styles.muted}>No effective payment entries as of {formatDay(ledger.state.asOf)}.</p>}
    <button type="button" className={styles.linkButton} onClick={onLedger}>{ledger.contract ? "Open ledger entries" : "Review contract requirements"}</button>
    <h3>Customer-reported payments</h3>
    {reports.length ? <div className={styles.tableWrap}><table className={styles.table}>
      <thead><tr><th>Reported paid date</th><th>Method</th><th>Amount</th><th>Review status</th></tr></thead>
      <tbody>{reports.slice(0, 4).map(r => <tr key={r.id}><td>{formatDay(r.paidDate)}</td><td>{r.method ? label(r.method) : "Not reported"}</td><td>{formatCents(r.amountCents)}</td><td>{label(r.status)}</td></tr>)}</tbody>
    </table></div> : <p className={styles.muted}>No customer-reported payments in loaded records.</p>}
    <p className={styles.muted}>Reports are not proof of settlement. Neither list establishes a payoff or complete payment history.</p>
    <div className={styles.actions}><button type="button" className={styles.linkButton} onClick={onReports}>Review payment reports</button>{financialHref && <><Link href={`${financialHref}${financialHref.includes("?") ? "&" : "?"}sheet=payments`}>Imported receipts</Link><Link href={`${financialHref}${financialHref.includes("?") ? "&" : "?"}sheet=statement`}>Statement review</Link></>}{libraryHref && <Link href={libraryHref}>Print / PDF history</Link>}</div>
  </section>;
}

/** Deliberately scoped to eligible local schedule evidence, not a lifetime credit history. */
export function AccountPaymentPerformance({ ledger, onReview }: { ledger: Awaited<ReturnType<typeof getAccountLedger>>; onReview: () => void }) {
  const p = ledger.contract ? ledger.paymentPerformance : null;
  const t = p?.timing;
  return <section className={styles.panel} aria-labelledby="performance-h">
    <h2 id="performance-h">Payment performance</h2>
    {t ? <><dl className={wb.performance}>
      {([["On time", t.onTime], ["1–30 late", t.late1to30], ["31–60 late", t.late31to60], ["61+ late", t.late61plus]] as const).map(([name, count]) => <div key={name}><dt>{name}</dt><dd>{count}</dd></div>)}
    </dl><p>{t.overdueUnpaid} overdue unpaid ({t.partialOverdue} partial) · {t.dueTodayUnpaid} due today unpaid</p>
    {t.onTimeRate !== null && <p><strong>{t.onTimeRate}%</strong> on time among completed installments already due.</p>}
    <p className={styles.muted}>Calculated from recorded local schedule and entries as of {formatDay(p!.asOf)}. Not independently verified lifetime history.</p></> : <p className={styles.muted}>Insufficient verified history for timing statistics. Review the local contract, opening balances and transaction evidence.</p>}
    {p && p.reversalEntries > 0 && <p>{p.reversalEntries} recorded reversal / return entries</p>}
    <button type="button" className={styles.linkButton} onClick={onReview}>Review payment schedule</button>
  </section>;
}