"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { addDays } from "../domain/money-dates";
import type { getPeriodControl } from "../server/period-control";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getPeriodControl>>;

export function PeriodControlScreen({ data }: { data: Data }) {
  const router = useRouter();
  const cutoff = data.current?.throughDate ?? null;
  const yesterday = addDays(data.today, -1);
  const [action, setAction] = useState<"FREEZE" | "REOPEN">(cutoff === yesterday ? "REOPEN" : "FREEZE");
  const [date, setDate] = useState(cutoff === yesterday ? "" : yesterday);
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const max = action === "REOPEN" && cutoff ? addDays(cutoff, -1) : addDays(data.today, -1);
  return <>
    <div className={styles.actions}><Link className={styles.button} href="/collections/daily-close">Daily close reviews</Link><Link className={styles.button} href="/collections/accounting">Accounting workbench</Link></div>
    <section className={styles.panel}>
      <h2>Posting status</h2>
      <strong className={cutoff ? styles.chipWarn : styles.chipGood}>{cutoff ? `Frozen through ${cutoff} (inclusive)` : "All posting dates open"}</strong>
      <p>{cutoff ? `New shadow postings dated ${addDays(cutoff, 1)} and later remain open. Earlier corrections require reopening; use the actual effective date supported by source evidence.` : "There is no historical posting freeze for this company."}</p>
      <p>Applies to internal ledger entries, schedule revisions, contract creation, shadow history imports and standalone openings, payments, returns, attachment and voids. Ledger policy changes require reopening all dates.</p>
      <p className={styles.warning}>This is not an official financial period close. The existing financial system stays authoritative; normal Active Accounts uploads and evidence/reconciliation reviews are not frozen. A frozen period does not certify historical balances, match payment totals, or lock external systems.</p>
    </section>
    <section className={styles.panel}>
      <h2>Change posting freeze</h2>
      <form onSubmit={async event => {
        event.preventDefault(); setBusy(true); setFeedback("");
        try {
          const result = await callCollections<{ message: string }>("/api/collections/period-control", { action, throughDate: date || null, expectedId: data.current?.id ?? null, reason, evidence, confirmed });
          setFeedback(result.message); router.refresh();
        } catch (error) { setFeedback(error instanceof Error ? error.message : "The freeze could not be saved."); }
        finally { setBusy(false); }
      }}>
        <div className={styles.actions}>
          <label>Action<select value={action} onChange={event => { const next = event.target.value as typeof action; setAction(next); setDate(next === "REOPEN" ? "" : addDays(data.today, -1)); setConfirmed(false); }}>
            <option value="FREEZE">Freeze through date</option>{cutoff ? <option value="REOPEN">Reopen historical dates</option> : null}
          </select></label>
          <label>{action === "FREEZE" ? "Freeze through (inclusive)" : "Keep frozen through (blank = reopen all)"}<input type="date" max={max} min={action === "FREEZE" && cutoff ? addDays(cutoff, 1) : undefined} required={action === "FREEZE"} value={date} onChange={event => { setDate(event.target.value); setConfirmed(false); }} /></label>
        </div>
        <label>Reason<textarea maxLength={1000} minLength={5} required value={reason} onChange={event => setReason(event.target.value)} /></label>
        <label>Reviewed evidence reference {action === "REOPEN" ? "(optional)" : ""}<input maxLength={1000} minLength={action === "FREEZE" ? 5 : undefined} required={action === "FREEZE"} value={evidence} placeholder="Close review, bank/deposit comparison, source report reference" onChange={event => setEvidence(event.target.value)} /></label>
        <label><input type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {action === "FREEZE" ? "I reviewed the shadow posting history through this date and understand which entries will be blocked." : "I reviewed why the dates must reopen and understand that existing review evidence may become stale."}</label>
        <div className={styles.actions}><button className={styles.primary} type="submit" disabled={busy || !confirmed}>{busy ? "Saving…" : action === "FREEZE" ? "Freeze posting dates" : "Reopen posting dates"}</button></div>
      </form>
      {feedback ? <p role="status">{feedback}</p> : null}
    </section>
    <section className={styles.panel}>
      <h2>Latest freeze history</h2>
      {!data.history.length ? <p>No posting freeze changes recorded.</p> : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Change</th><th>Frozen through</th><th>Reviewed by</th><th>Recorded (Central)</th><th>Reason</th><th>Evidence reference</th></tr></thead><tbody>
        {data.history.map(event => <tr key={event.id}><td>{event.action === "FREEZE" ? "Freeze" : "Reopen"}</td><td>{event.throughDate ?? "All open"}</td><td>{event.reviewer}</td><td>{formatWhen(event.recordedAt)}</td><td>{event.reason}</td><td>{event.evidence || "—"}</td></tr>)}
      </tbody></table></div>}
    </section>
  </>;
}
