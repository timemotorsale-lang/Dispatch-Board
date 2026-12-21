import Link from "next/link";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import type { observedVintages } from "../domain/command-history";
import type { loadRecordedRecoveryTrend } from "../server/command-history-service";
import { CommandExportActions } from "./command-export-actions";
import styles from "./collections.module.css";

export type CommandHistoryData = {
  vintage: ReturnType<typeof observedVintages>;
  recovery: Awaited<ReturnType<typeof loadRecordedRecoveryTrend>> | null;
};

const count = (n: number) => n.toLocaleString("en-US");

export function CommandHistoryScreen({ data }: { data: CommandHistoryData }) {
  const { vintage, recovery } = data;
  return <>
    <section className={`${styles.card2} ${styles.span2}`} aria-labelledby="command-observed-vintage">
      <div className={styles.cardHead}><h2 id="command-observed-vintage">Reported accounts by contract month</h2><span className={styles.muted}>{vintage.asOf ? formatDay(vintage.asOf) : "No report"}</span>{vintage.available && <CommandExportActions sheet="risk" table="vintage" />}</div>
      <div className={styles.cardBody}>
        {!vintage.available ? <p className={styles.empty}>No usable latest report for this analysis.</p> : vintage.rows.length === 0 ? <p className={styles.empty}>No visible accounts in this report.</p> :
          <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Contract month</th><th scope="col" className={styles.num}>Reported accounts</th><th scope="col" className={styles.num}>Past due accounts</th><th scope="col" className={styles.num}>Past due %</th><th scope="col" className={styles.num}>Past due</th><th scope="col" className={styles.num}>Balance</th></tr></thead>
            <tbody>{vintage.rows.map(r => <tr key={r.month}><th scope="row">{r.month}</th><td className={styles.num}>{count(r.accountCount)}</td><td className={styles.num}>{count(r.lateCount)}</td><td className={styles.num}>{r.latePercent}%</td><td className={styles.num}>{formatCents(r.pastDueCents)}</td><td className={styles.num}>{formatCents(r.balanceCents)}</td></tr>)}</tbody>
          </table></div>}
        <p className={styles.muted}>Composition of the latest usable imported Active Accounts report. Only contract dates from accounts refreshed by that report are used. Missing or incompatible dates appear as Unknown. These are surviving reported accounts, not the full original loan cohort.</p>
      </div>
    </section>
    {recovery && <section className={`${styles.card2} ${styles.span2}`} aria-labelledby="command-recovery-trend">
      <div className={styles.cardHead}><h2 id="command-recovery-trend">Internal recovery activity · six months</h2><span className={styles.badgeWarn}>Internal recovery evidence</span>{recovery.rows.length > 0 && <CommandExportActions sheet="risk" table="recovery" />}</div>
      <div className={styles.cardBody}>
        {recovery.issue && <p className={styles.warning}>{recovery.issue}</p>}
        {recovery.rows.length > 0 && <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Month</th><th scope="col" className={styles.num}>Sale records</th><th scope="col" className={styles.num}>Sale proceeds</th><th scope="col" className={styles.num}>Costs</th><th scope="col" className={styles.num}>Deficiency</th><th scope="col" className={styles.num}>Surplus</th><th scope="col" className={styles.num}>Approvals</th><th scope="col" className={styles.num}>Approved charge-off</th><th scope="col" className={styles.num}>Recovery records</th><th scope="col" className={styles.num}>Reported recovery</th></tr></thead>
          <tbody>{recovery.rows.map(r => <tr key={r.month}><th scope="row">{r.month}</th>
            <td className={styles.num}>{count(r.sale.count)}{r.sale.issues ? <><br/><span className={styles.badgeWarn}>{count(r.sale.issues)} review</span></> : null}</td><td className={styles.num}>{formatCents(r.sale.cents)}</td><td className={styles.num}>{formatCents(r.costCents)}</td><td className={styles.num}>{formatCents(r.deficiencyCents)}</td><td className={styles.num}>{formatCents(r.surplusCents)}</td>
            <td className={styles.num}>{count(r.approved.count)}{r.approved.issues ? <><br/><span className={styles.badgeWarn}>{count(r.approved.issues)} review</span></> : null}</td><td className={styles.num}>{formatCents(r.approved.cents)}</td>
            <td className={styles.num}>{count(r.recovery.count)}{r.recovery.issues ? <><br/><span className={styles.badgeWarn}>{count(r.recovery.issues)} review</span></> : null}</td><td className={styles.num}>{formatCents(r.recovery.cents)}</td></tr>)}</tbody>
        </table></div>}
        <p className={styles.muted}>Internal repo sale recording month, charge-off approval month and reported recovery receipt month. A dash indicates no usable record amount, not a confirmed zero. These groups may overlap: do not sum them as realized losses or settled cash. The existing financial system remains authoritative during parallel testing.</p>
      </div>
    </section>}
    <section className={`${styles.card2} ${styles.span2}`} aria-labelledby="command-risk-coverage">
      <div className={styles.cardHead}><h2 id="command-risk-coverage">Historical risk evidence</h2><Link href="/collections/dashboard">Management reports</Link></div>
      <div className={styles.cardBody}>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Analysis</th><th scope="col">Required source before releasing the metric</th></tr></thead><tbody>
          <tr><th scope="row">Static pool / vintage loss rates</th><td>Complete original booked contracts, including closed, paid off and charged-off accounts; original financed amounts and reconciled lifetime loss activity.</td></tr>
          <tr><th scope="row">First-payment default</th><td>Original contractual first due date and amount plus complete, verified payment allocations and returns through an approved observation cutoff.</td></tr>
          <tr><th scope="row">Liquidation, charge-off and net loss trend</th><td>Reconciled source system sale, expense, charge-off and recovery transactions with effective dates and complete coverage.</td></tr>
        </tbody></table></div>
        {recovery && <div className={styles.actions} style={{ marginTop: 8 }}><Link href="/collections/migration-readiness">Review historical financial evidence</Link><Link href="/collections/reconciliation">Reconcile transactions</Link></div>}
      </div>
    </section>
  </>;
}
