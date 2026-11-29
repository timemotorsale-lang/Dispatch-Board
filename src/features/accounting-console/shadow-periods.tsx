"use client";

import { useState } from "react";
import { closeMonthRange } from "@/lib/accounting-console/month-close";
import type { ShadowPeriods as Periods } from "@/lib/accounting-console/shadow-periods";
import styles from "./accounting-console.module.css";

export function ShadowPeriods({ periods, asOf, canReview, busy, run, showTrial, initialMonth }: {
  initialMonth?: string; periods: Periods; asOf: string; canReview: boolean; busy: boolean;
  showTrial: (date: string) => Promise<boolean>;
  run: (body: Record<string, unknown>, success: string) => Promise<boolean>;
}) {
  const [month, setMonth] = useState(initialMonth ?? "");
  const [reference, setReference] = useState("");
  const [checkedRevision, setCheckedRevision] = useState("");
  const [reopen, setReopen] = useState<{ id: string; through: string } | null>(null);
  const [reason, setReason] = useState("");
  const through = closeMonthRange(month)?.to;
  const matchesReview = Boolean(through && asOf === through);
  return <section className={styles.panel} aria-label="Shadow period locks">
    <div className={styles.rowHead}>
      <div><h2>Period locks</h2>
        <p>{periods.lockedThrough ? "Locked through " + periods.lockedThrough : "No shadow periods are locked."}</p></div>
      {canReview && periods.currentId && <button className={styles.button} type="button" disabled={busy} onClick={() => { setReason(""); setReopen(reopen ? null : { id: periods.currentId!, through: periods.lockedThrough! }); }}>{reopen ? "Cancel reopen" : "Reopen latest lock"}</button>}
    </div>
    <p>Lock reviewed dates against new journals and reversals. This does not close the month in Wave.</p>
    {canReview && (reopen ? <form className={styles.inlineForm} onSubmit={event => {
      event.preventDefault();
      void run({ action: "SHADOW_REOPEN", id: reopen.id, reason }, "Shadow period reopened. The reason is in history.").then(success => {
        if (success) { setReopen(null); setReason(""); }
      });
    }}>
      <p>Reopening the selected lock through {reopen.through}.</p>
      <label>Reopen reason<input required minLength={12} maxLength={250} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <button type="submit" className={styles.primary} disabled={busy}>Confirm reopen</button>
    </form> : <form className={styles.inlineForm} onSubmit={event => {
      event.preventDefault();
      if (!matchesReview || !checkedRevision || checkedRevision !== periods.revision) return;
      void run({ action: "SHADOW_LOCK", month, reference, expectedRevision: checkedRevision }, "Shadow ledger locked through the selected month.").then(success => {
        if (success) { setMonth(""); setReference(""); setCheckedRevision(""); }
      });
    }}>
      <label>Lock through month<input type="month" required value={month} onChange={event => { setMonth(event.target.value); setReference(""); setCheckedRevision(""); }} /></label>
      {through && (!matchesReview || Boolean(checkedRevision && checkedRevision !== periods.revision)) &&
        <button type="button" className={styles.button} disabled={busy} onClick={() => void showTrial(through).then(success => {
          if (success) { setCheckedRevision(""); setReference(""); }
        })}>Open month-end trial balance</button>}
      {matchesReview && <label>Review reference<input required minLength={12} maxLength={250} value={reference} onChange={event => {
        setReference(event.target.value);
        if (!checkedRevision) setCheckedRevision(periods.revision);
      }} placeholder="e.g. Reviewed close worksheet number" /></label>}
      <button type="submit" className={styles.primary} disabled={busy || !matchesReview || reference.trim().length < 12 || checkedRevision !== periods.revision}>Lock reviewed dates</button>
    </form>)}
    {periods.history.length > 0 && <details>
      <summary>Period lock history</summary>
      <ul className={styles.lineList}>{periods.history.map(item => <li key={item.id}>
        <div><strong>{item.through} · {item.reopenedAt ? "Reopened" : "Locked"}</strong><p>{item.reviewReference}</p>{item.reviewedRevision && <small>Ledger revision {item.reviewedRevision}</small>}
          {item.reopenReason && <p>{item.reopenReason}</p>}</div>
        <span>{new Date(item.reopenedAt ?? item.closedAt).toLocaleDateString()}</span>
      </li>)}</ul>
    </details>}
  </section>;
}
