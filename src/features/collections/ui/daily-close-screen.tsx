"use client";

import { useState } from "react";
import Link from "next/link";
import { CashierEvidenceScreen, ShadowSealScreen } from "./cashier-evidence-screen";
import { useRouter } from "next/navigation";
import { CLOSE_SOURCE_LABEL } from "../domain/daily-close";
import { formatCents } from "../domain/money-dates";
import type { getDailyClose } from "../server/daily-close-service";
import { callCollections, formatWhen, label } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getDailyClose>>;

const reviewLabel = (status: string) => status === "MATCHED" ? "Totals matched" : "Unresolved differences";
const displayDollars = (cents: number | undefined) => cents === undefined ? "" : (cents / 100).toFixed(2);

export function DailyCloseScreen({ data, today, invalidDate, view }: { data: Data; today: string; invalidDate?: boolean; view: "review" | "evidence" | "seal" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const latest = data.latest;
  const received = data.totals.reduce((sum, row) => sum + row.receivedCents, 0);
  const reversed = data.totals.reduce((sum, row) => sum + row.reversedCents, 0);
  return <>
    <div className={styles.actions}>
      <form className={styles.actions} action="/collections/daily-close" method="GET">
        <input type="hidden" name="view" value={view} />
        <label>Business date<input type="date" name="date" max={today} defaultValue={data.date} required /></label>
        <button type="submit">View day</button>
      </form>
      <Link className={styles.button} href="/collections/accounting">Accounting workbench</Link>
      <Link className={styles.button} href="/collections/period-control">Posting freeze</Link>
      <a className={styles.button} href={`/api/collections/daily-close?date=${data.date}&format=csv`}>Download unmapped inventory</a>
    </div>
    {invalidDate ? <p className={styles.warning}>Date was invalid or in the future. Showing today.</p> : null}
    <p className={styles.warning}>Shadow review only. These are recorded ledger amounts, not verified deposits or receipts. Saving or sealing a review does not lock the ledger, post to accounting, change customer balances or satisfy cutover readiness.</p>
    <section className={styles.panel} aria-labelledby="close-totals">
      <h2 id="close-totals">Daily activity</h2>
      <div className={styles.actions}>
        <strong>{data.entryCount} ledger entries</strong><span>Payment credits: {formatCents(received)}</span><span>Reversals / returns: {formatCents(reversed)}</span>
        <span className={`${styles.chip} ${data.stale ? styles.chipWarn : latest?.status === "MATCHED" ? styles.chipGood : latest ? styles.chipDanger : styles.chipNeutral}`}>{data.stale ? "Review stale: ledger changed" : latest ? reviewLabel(latest.status) : "Not reviewed"}</span>
      </div>
      {!data.entryCount ? <p>No shadow ledger entries for this date. This does not establish that no customer payments occurred.</p> : null}
    </section>
    <nav className={styles.tabbar} aria-label="Daily close sheets">
      {([["review", "Daily review"], ["evidence", "Tender evidence"], ["seal", "Review seal"]] as const).map(([key, name]) => <Link key={key} href={`/collections/daily-close?date=${data.date}&view=${key}`} aria-current={view === key ? "page" : undefined}>{name}</Link>)}
    </nav>
    {view === "evidence" ? <CashierEvidenceScreen data={data} /> : view === "seal" ? <ShadowSealScreen data={data} /> : <>
    <section className={styles.panel} aria-labelledby="close-review">
      <h2 id="close-review">Compare recorded and observed totals</h2>
      <p className={styles.muted}>Use gross credit and reversal totals from independent evidence for the same date, not processor net deposits. For imported, manual or system entries, compare the source report without assuming a settlement method.</p>
      <form onSubmit={async event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        setBusy(true); setFeedback(null);
        try {
          const result = await callCollections<{ message: string }>("/api/collections/daily-close", {
            date: data.date, fingerprint: data.fingerprint, expectedReviewId: latest?.id ?? null,
            observations: data.totals.map(row => ({ source: row.source, received: form.get(`${row.source}-received`), reversed: form.get(`${row.source}-reversed`) })),
            evidence: form.get("evidence"), note: form.get("note"), confirmBlankZero: form.get("zero") === "on", confirmReview: form.get("confirm") === "on"
          });
          setFeedback({ ok: true, text: result.message }); router.refresh();
        } catch (error) { setFeedback({ ok: false, text: error instanceof Error ? error.message : "Review could not be saved." }); }
        finally { setBusy(false); }
      }}>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Recorded source</th><th scope="col">Credits</th><th scope="col">Observed credits ($)</th><th scope="col">Reversals</th><th scope="col">Observed reversals ($)</th></tr></thead>
            <tbody>{data.totals.map(row => {
              const prev = latest?.observations.find(observation => observation.source === row.source);
              return <tr key={row.source}>
                <th scope="row">{CLOSE_SOURCE_LABEL[row.source]}</th><td>{formatCents(row.receivedCents)} <small>({row.receivedCount})</small></td>
                <td><input aria-label={`${CLOSE_SOURCE_LABEL[row.source]} observed credits`} name={`${row.source}-received`} inputMode="decimal" maxLength={13} defaultValue={displayDollars(prev?.receivedCents)} /></td>
                <td>{formatCents(row.reversedCents)} <small>({row.reversedCount})</small></td>
                <td><input aria-label={`${CLOSE_SOURCE_LABEL[row.source]} observed reversals`} name={`${row.source}-reversed`} inputMode="decimal" maxLength={13} defaultValue={displayDollars(prev?.reversedCents)} /></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className={styles.form} style={{ marginTop: 12 }}>
          <label className={styles.wide}>Evidence / count-sheet references<textarea name="evidence" maxLength={1000} minLength={5} defaultValue={latest?.evidence} required /></label>
          <label className={styles.wide}>Discrepancy reason and follow-up (required if totals differ)<textarea name="note" maxLength={1000} defaultValue={latest?.note} /></label>
          <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input type="checkbox" name="zero" /> I checked any blank amounts and confirmed zero activity.</label>
          <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input type="checkbox" name="confirm" required /> I checked independent evidence for this business date.</label>
          <div className={styles.actions}><button className={styles.primary} disabled={busy}>{busy ? "Saving…" : "Save shadow review"}</button></div>
          {feedback && <p className={feedback.ok ? styles.muted : styles.warning} role={feedback.ok ? "status" : "alert"}>{feedback.text}</p>}
        </div>
      </form>
    </section>
    <section className={styles.panel} aria-labelledby="close-history">
      <h2 id="close-history">Review history</h2>
      {!data.history.length ? <p>No reviews have been saved for this date.</p> : <>
        {data.historyCount > data.history.length ? <p className={styles.muted}>Showing latest {data.history.length} of {data.historyCount} reviews. Earlier records remain in the audit log.</p> : null}
        {data.history.map((review, index) => <details key={review.id} open={index === 0}>
          <summary>{formatWhen(review.recordedAt)} · {review.recordedBy} · {reviewLabel(review.status)}{review.fingerprint !== data.fingerprint ? " (superseded ledger snapshot)" : ""}</summary>
          <p>Evidence: {review.evidence}</p>{review.note ? <p>Follow-up: {review.note}</p> : null}
          <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Source</th><th scope="col">Recorded / observed credits</th><th scope="col">Recorded / observed reversals</th><th scope="col">Observed minus recorded</th></tr></thead><tbody>{review.comparison.map(row => <tr key={row.source}><th scope="row">{CLOSE_SOURCE_LABEL[row.source]}</th><td>{formatCents(row.receivedCents)} / {formatCents(row.observedReceivedCents)}</td><td>{formatCents(row.reversedCents)} / {formatCents(row.observedReversedCents)}</td><td>Credits {formatCents(row.receivedDifferenceCents)}; reversals {formatCents(row.reversedDifferenceCents)}</td></tr>)}</tbody></table></div>
        </details>)}
      </>}
    </section>
    <section className={styles.panel} aria-labelledby="close-accounting-draft">
      <h2 id="close-accounting-draft">Accounting review inventory</h2>
      <p className={styles.muted}>All categories are unmapped pending accountant-approved general-ledger and tax treatment. No journal, settlement or QuickBooks import is generated.</p>
      {data.inventory.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Source</th><th scope="col">Ledger category</th><th scope="col">Entries</th><th scope="col">Recorded amount</th></tr></thead><tbody>{data.inventory.map(row => <tr key={`${row.source}:${row.type}`}><th scope="row">{CLOSE_SOURCE_LABEL[row.source]}</th><td>{label(row.type)}</td><td>{row.count}</td><td>{formatCents(row.amountCents)}</td></tr>)}</tbody></table></div> : <p>Nothing to map for this business date.</p>}
    </section>
    </>}
  </>;
}
