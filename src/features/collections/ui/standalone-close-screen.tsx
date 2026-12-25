"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { STANDALONE_TENDERS, STANDALONE_TENDER_LABEL, type EvidenceRow } from "../domain/standalone-close";
import { formatCents } from "../domain/money-dates";
import type { getStandaloneClose } from "../server/standalone-close-service";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getStandaloneClose>>;
const amount = (cents: number | undefined) => cents === undefined ? "" : (cents / 100).toFixed(2);
function EvidenceTable({ rows, classify, data }: { rows: EvidenceRow[]; classify?: boolean; data: Data }) {
  if (!rows.length) return <p className={styles.muted}>No entries.</p>;
  const prior = data.stale ? null : data.latest;
  return <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Contract / customer</th><th>Type / source reference</th><th>Amount</th><th>Evidence</th>{classify && <th>Observed tender</th>}</tr></thead><tbody>{rows.map(row => <tr key={row.id}>
    <td>{row.opening?.reference ?? row.openingId}<br /><span className={styles.muted}>{row.opening?.customer ?? "Opening not found"}</span></td>
    <td>{row.type === "PAYMENT" ? "Payment" : "Return"}<br />{row.reference}{row.reversesTransactionId ? <><br /><small>Original: {row.reversesTransactionId}</small></> : null}</td>
    <td>{formatCents(row.amountCents)}</td><td>{row.evidence}<br /><small>{formatWhen(row.recordedAt)}</small></td>
    {classify && <td><select name={`tender:${row.id}`} aria-label={`Tender for ${row.reference}`} defaultValue={prior?.classifications.find(item => item.id === row.id)?.tender ?? ""} required><option value="">Choose tender</option>{STANDALONE_TENDERS.map(tender => <option key={tender} value={tender}>{STANDALONE_TENDER_LABEL[tender]}</option>)}</select></td>}
  </tr>)}</tbody></table></div>;
}
export function StandaloneCloseScreen({ data, today, invalidDate }: { data: Data; today: string; invalidDate?: boolean }) {
  const router = useRouter(), [busy, setBusy] = useState(false), [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const latest = data.latest, prior = data.stale ? null : latest;
  const received = data.openRows.filter(r => r.type === "PAYMENT").reduce((sum, r) => sum + r.amountCents, 0), returned = data.openRows.filter(r => r.type === "RETURNED_PAYMENT").reduce((sum, r) => sum + r.amountCents, 0);
  const reviewStatus = data.issues.length ? "Integrity exceptions" : data.stale ? "Review stale" : latest?.status === "MATCHED" ? "Totals matched" : latest ? "Unresolved differences" : "Not reviewed";
  return <>
    <div className={styles.actions}><form className={styles.actions} action="/collections/standalone-close" method="GET"><label>Effective date<input type="date" name="date" max={today} defaultValue={data.date} required /></label><button type="submit">View day</button></form><Link href={`/collections/daily-close?date=${data.date}`} className={styles.button}>Imported ledger close</Link>{prior && !data.issues.length ? <a className={styles.button} href={`/api/collections/standalone-close?date=${data.date}&format=csv`}>Export reviewed inventory</a> : null}</div>
    {invalidDate && <p className={styles.warning}>Invalid or future date. Showing today.</p>}
    <p className={styles.warning}>Internal review of open standalone contracts only. No funds are collected or returned, no ledger or accounting posting is made and no official receipt is issued. Do not add this evidence to imported-ledger totals after attachment.</p>
    <section className={styles.panel}><h2>Daily register</h2><div className={styles.actions}><strong>{data.openRows.length} open entries</strong><span>Recorded payments: {formatCents(received)}</span><span>Recorded returns: {formatCents(returned)}</span><span className={`${styles.chip} ${reviewStatus === "Totals matched" ? styles.chipGood : data.issues.length || latest?.status === "DIFFERENCES" ? styles.chipDanger : styles.chipWarn}`}>{reviewStatus}</span></div>{!data.openRows.length && <p>No recorded open standalone entries. This does not establish that no payments occurred.</p>}{data.issues.length > 0 && <div className={styles.warning}><strong>Review blocked. Investigate the source evidence; no partial review may be saved.</strong><ul>{data.issues.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}</section>
    <section className={styles.panel}><h2>Review open evidence</h2><p className={styles.muted}>Classify each entry from independent evidence. Compare gross observed payments and returns for the open standalone entries only, excluding imported-account transactions.</p>
      <form onSubmit={async event => {
        event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setFeedback(null);
        try { const result = await callCollections<{ message: string }>("/api/collections/standalone-close", { date: data.date, fingerprint: data.fingerprint, expectedReviewId: latest?.id ?? null, classifications: Object.fromEntries(data.openRows.map(r => [r.id, form.get(`tender:${r.id}`)])), observations: Object.fromEntries(STANDALONE_TENDERS.map(t => [t, { received: form.get(`${t}:received`), returned: form.get(`${t}:returned`) }])), evidence: form.get("evidence"), note: form.get("note"), confirmBlankZero: form.get("zero") === "on", confirmReview: form.get("confirmed") === "on" }); setFeedback({ ok: true, text: result.message }); router.refresh(); } catch (error) { setFeedback({ ok: false, text: error instanceof Error ? error.message : "Review was not saved." }); } finally { setBusy(false); }
      }}>
        <fieldset disabled={busy || data.issues.length > 0}><EvidenceTable rows={data.openRows} classify data={data} />
        <h3>Observed tender totals</h3><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Tender</th><th>Received ($)</th><th>Returned ($)</th>{prior && <><th>Last reviewed received difference</th><th>Last reviewed returned difference</th></>}</tr></thead><tbody>{STANDALONE_TENDERS.map(t => { const row = prior?.comparison.find(r => r.tender === t); return <tr key={t}><td>{STANDALONE_TENDER_LABEL[t]}</td><td><input name={`${t}:received`} inputMode="decimal" defaultValue={amount(row?.receivedCents)} aria-label={`${STANDALONE_TENDER_LABEL[t]} received`} placeholder="0.00" /></td><td><input name={`${t}:returned`} inputMode="decimal" defaultValue={amount(row?.returnedCents)} aria-label={`${STANDALONE_TENDER_LABEL[t]} returned`} placeholder="0.00" /></td>{prior && <><td>{formatCents(row?.receivedDifferenceCents ?? 0)}</td><td>{formatCents(row?.returnedDifferenceCents ?? 0)}</td></>}</tr>; })}</tbody></table></div>
        <div className={styles.form}><label>Source evidence / report references<textarea name="evidence" required minLength={5} maxLength={1000} defaultValue={prior?.evidence ?? ""} /></label><label>Discrepancy and follow-up (required if differences)<textarea name="note" maxLength={1000} defaultValue={prior?.note ?? ""} /></label></div>
        <p><label className={styles.check}><input type="checkbox" name="zero" /> I checked any blank observed amounts as zero.</label></p><p><label className={styles.check}><input type="checkbox" name="confirmed" required /> I checked these entries and amounts against independent evidence for this date.</label></p><button className={styles.primary} type="submit">{busy ? "Saving…" : "Save evidence review"}</button></fieldset>
      </form>{feedback && <p role="status" className={feedback.ok ? styles.notice : styles.warning}>{feedback.text}</p>}
    </section>
    <section className={styles.panel}><details><summary>Attached contract history ({data.attachedRows.length}) — not counted here</summary><p>Attached history is preserved for traceability. Review matched entries in the linked imported account&apos;s ledger.</p><EvidenceTable rows={data.attachedRows} data={data} /></details>{data.excludedRows.length > 0 && <details><summary>Excluded opening evidence ({data.excludedRows.length})</summary><EvidenceTable rows={data.excludedRows} data={data} /></details>}</section>
    <section className={styles.panel}><details><summary>Review history ({data.historyCount})</summary>{data.history.map(r => <details key={r.id}><summary>{formatWhen(r.recordedAt)} · {r.status === "MATCHED" ? "Matched" : "Differences"}{r.fingerprint !== data.fingerprint ? " · Stale evidence" : ""}</summary><p>Review {r.id} · Recorded by {r.userId ?? "Unknown"}</p><p>{r.evidence}</p>{r.note && <p>{r.note}</p>}<div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Tender</th><th>Recorded payments / returns</th><th>Observed payments / returns</th><th>Difference payments / returns</th></tr></thead><tbody>{r.comparison.map(c => <tr key={c.tender}><td>{STANDALONE_TENDER_LABEL[c.tender]}</td><td>{formatCents(c.recordedReceivedCents)} / {formatCents(c.recordedReturnedCents)}</td><td>{formatCents(c.receivedCents)} / {formatCents(c.returnedCents)}</td><td>{formatCents(c.receivedDifferenceCents)} / {formatCents(c.returnedDifferenceCents)}</td></tr>)}</tbody></table></div><p>{r.entries.length} recorded open entries in this immutable snapshot.</p></details>)}{data.historyCount > 50 && <p>Showing the most recent 50 reviews.</p>}</details></section>
  </>;
}


