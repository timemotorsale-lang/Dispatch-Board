"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { formatCents } from "../domain/money-dates";
import { SETTLEMENT_SOURCES, SETTLEMENT_SOURCE_LABEL, type SettlementSource } from "../domain/settlement";
import type { getSettlementRegister } from "../server/settlement-service";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getSettlementRegister>>;
const dollars = (cents?: number) => cents === undefined ? "" : (cents / 100).toFixed(2);
const batchStatus = (batch: Data["batches"][number]) => batch.state === "VOIDED" ? "Voided" : batch.stale ? "Stale - review again" : batch.comparison.status === "MATCHED" ? "Matched" : "Differences";
const periodLink = (from: string, to: string) => `/collections/settlement?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;

export function SettlementScreen({ data, today, invalid }: { data: Data; today: string; invalid: boolean }) {
  const router = useRouter(), [selected, select] = useState<string | null>(null), [source, setSource] = useState<SettlementSource>("PROCESSOR");
  const [busy, setBusy] = useState(false), [feedback, setFeedback] = useState<{ success: boolean; text: string } | null>(null);
  const pending = useRef<{ bodyKey: string; requestId: string } | null>(null);
  const batch = data.batches.find(b => b.key === selected), candidates = data.candidates.filter(e => e.source === null || e.source === source);
  const previousKeys = new Set(batch?.entries.map(e => e.key) ?? []);
  const matched = data.batches.filter(b => b.state === "ACTIVE" && !b.stale && b.comparison.status === "MATCHED").length;
  async function send(body: Record<string, unknown>) {
    if (busy) return;
    const complete = { ...body, from: data.from, to: data.to }, bodyKey = JSON.stringify(complete);
    if (pending.current?.bodyKey !== bodyKey) pending.current = { bodyKey, requestId: crypto.randomUUID() };
    setBusy(true); setFeedback(null);
    try {
      const result = await callCollections<{ message: string }>("/api/collections/settlement", { ...complete, requestId: pending.current.requestId });
      pending.current = null; setFeedback({ success: true, text: result.message }); router.refresh();
    } catch (error) { setFeedback({ success: false, text: error instanceof Error ? error.message : "Review was not saved." }); }
    finally { setBusy(false); }
  }

  return <>
    <div className={styles.actions}>
      <form className={styles.actions} action="/collections/settlement"><label>Activity from<input name="from" type="date" max={today} defaultValue={data.from} required /></label><label>Through (up to 7 days)<input name="to" type="date" max={today} defaultValue={data.to} required /></label><button type="submit">View period</button></form>
      <Link className={styles.button} href={`/collections/daily-close?date=${data.to}`}>Imported ledger close</Link><Link className={styles.button} href={`/collections/standalone-close?date=${data.to}`}>Standalone close</Link>
    </div>
    {invalid && <p className={styles.warning} role="alert">Invalid period. Showing today. Choose up to seven consecutive effective dates.</p>}
    <p className={styles.warning}>Compare independent settlement reports and exact bank statement lines. This review is not a payment capture, bank-feed integration, accounting posting or proof of complete deposit coverage. Do not enter card, bank account or other credential numbers.</p>
    <section className={styles.panel}><h2>Matched evidence coverage</h2>
      <p>Only current matched batches with these exact activity dates contribute. Other-period claims, stale reviews and unresolved entries are not counted as matched here. The denominator is eligible recorded gross receipts, not contracted amounts due or full bank activity.</p>
      {data.coverage.groups.some(row => row.ambiguous > 0) && <p className={styles.warning}>Candidate references overlap. Gross coverage percentages for affected origins are withheld until the duplicate evidence is resolved; candidate gross totals may include overlapping records.</p>}
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Origin</th><th>Matched / eligible entries</th><th>Eligible gross</th><th>Matched gross</th><th>Matched returns</th><th>Gross evidence coverage</th></tr></thead><tbody>{data.coverage.groups.map(row => <tr key={row.origin}><td>{row.origin === "IMPORTED_LEDGER" ? "Imported / shadow ledger" : "Standalone"}</td><td>{row.matched} / {row.eligible}</td><td>{formatCents(row.eligible ? row.gross : null)}</td><td>{formatCents(row.matched ? row.matchedGross : null)}</td><td>{formatCents(row.matched ? row.matchedReturn : null)}</td><td>{row.coveragePercent === null ? "—" : `${row.coveragePercent.toFixed(1)}%`}</td></tr>)}</tbody></table></div>
      <p>{data.coverage.matchedBatches} current matched batches · observed net bank movement {formatCents(data.coverage.matchedBankNet)} (combined origin totals after recorded fees).</p>
      <h3>Recorded receipt allocation</h3><p>{data.allocationSummary.allocatedCount} of {data.allocationSummary.receiptCount} matched imported-ledger receipts have complete stored posting-time splits. These are local recorded gross allocations, not independently verified source categories, current ledger replay or net allocations after returns.</p>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr>{Object.keys(data.allocationSummary.amounts).map(key => <th key={key}>{key.replaceAll("_", " ")}</th>)}</tr></thead><tbody><tr>{Object.entries(data.allocationSummary.amounts).map(([key, cents]) => <td key={key}>{formatCents(data.allocationSummary.allocatedCount ? cents : null)}</td>)}</tr></tbody></table></div>
      {data.allocationSummary.unresolved.length > 0 && <p className={styles.warning}>{data.allocationSummary.unresolved.length} matched receipts lack consistent stored allocation evidence. Their amounts are excluded from allocation totals, not assumed to be principal.</p>}
      <p>Portfolio collection rates against contractual obligations remain unavailable until source schedule, allocation, settlement and period coverage are verified.</p>
    </section>
    <section className={styles.panel}><h2>Batch register</h2><div className={styles.actions}><span>{data.batches.length} batches for this exact activity period</span><span>{matched} current matched</span><button type="button" className={styles.primary} onClick={() => { select(null); setSource("PROCESSOR"); }}>New batch</button></div>
      {data.batches.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Batch / bank reference</th><th>Channel</th><th>Settlement date</th><th>Observed net</th><th>Status</th><th>Action</th></tr></thead><tbody>{data.batches.map(row => <tr key={row.key}><td>{row.batchReference}<br /><small>{row.bankReference}</small></td><td>{SETTLEMENT_SOURCE_LABEL[row.source]}</td><td>{row.settledDate}</td><td>{formatCents(row.bankNetCents)}</td><td><span className={`${styles.badge} ${batchStatus(row) === "Matched" ? styles.badgeGood : styles.badgeWarn}`}>{batchStatus(row)}</span></td><td><button type="button" onClick={() => { select(row.key); setSource(row.source); }}>{selected === row.key ? "Selected" : "Review / correct"}</button></td></tr>)}</tbody></table></div> : <p>No batch review for this period. This is not confirmation of zero deposits.</p>}
    </section>
    <section className={styles.panel} key={`${selected ?? "new"}`}><h2>{batch ? `Review batch ${batch.batchReference}` : "Record new batch"}</h2>
      {batch && <p className={styles.muted}>Original recorded status: {batch.comparison.status}. Corrections preserve prior evidence and require a reason. Stale active entries retain claims until corrected or voided.</p>}
      <form onSubmit={event => {
        event.preventDefault(); const form = new FormData(event.currentTarget);
        void send({ action: "REVIEW", token: data.token, expectedId: batch?.id ?? null, source, batchReference: form.get("batchReference"), bankReference: form.get("bankReference"), settledDate: form.get("settledDate"), received: form.get("received"), returned: form.get("returned"), fees: form.get("fees"), bankNet: form.get("bankNet"), evidence: form.get("evidence"), note: form.get("note"), entries: form.getAll("entry"), confirmEvidence: form.get("confirmed") === "on" });
      }}>
        <fieldset className={styles.settlementFieldset} disabled={busy}><div className={styles.form}>
          <label>Settlement channel<select value={source} onChange={e => setSource(e.target.value as SettlementSource)} disabled={Boolean(batch)}>{SETTLEMENT_SOURCES.map(s => <option key={s} value={s}>{SETTLEMENT_SOURCE_LABEL[s]}</option>)}</select></label>
          <label>Settlement / deposit date<input type="date" name="settledDate" min={data.to} max={today} defaultValue={batch?.settledDate ?? today} required /></label>
          <label>Source batch reference<input name="batchReference" defaultValue={batch?.batchReference ?? ""} minLength={2} maxLength={150} required readOnly={Boolean(batch)} /></label>
          <label>Bank statement line reference<input name="bankReference" defaultValue={batch?.bankReference ?? ""} minLength={2} maxLength={150} required /></label>
        </div>
        <h3>Select exact recorded entries</h3>
        <p className={styles.muted}>Imported entries without a verified tender are shown as requiring statement verification. Classify these only when the exact source transaction is on the selected settlement report.</p>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Select</th><th>Effective date</th><th>Account / transaction</th><th>Type / tender</th><th>Amount</th><th>Existing claim</th></tr></thead><tbody>{candidates.map(entry => {
          const blocked = Boolean(entry.claimedBy && entry.claimedBy.key !== batch?.key);
          return <tr key={entry.key}><td><input type="checkbox" name="entry" value={entry.key} aria-label={`Select transaction ${entry.reference}`} disabled={blocked} defaultChecked={!blocked && previousKeys.has(entry.key)} /></td><td>{entry.effectiveDate}</td><td>{entry.accountRef}<br /><span className={styles.muted}>{entry.reference} · {entry.origin === "STANDALONE" ? "Standalone" : "Imported ledger"}</span></td><td>{entry.type.replaceAll("_", " ")}<br /><small>{entry.source ? SETTLEMENT_SOURCE_LABEL[entry.source] : "Verify tender in report"}</small></td><td>{formatCents(entry.amountCents)}</td><td>{entry.claimedBy ? <Link href={periodLink(entry.claimedBy.from, entry.claimedBy.to)}>{entry.claimedBy.reference}</Link> : "Available"}</td></tr>;
        })}</tbody></table></div>
        {!candidates.length && <p>No eligible records in this period and channel.</p>}
        {batch?.stale && <p className={styles.warning}>Some previous entries or their reviews changed. Re-select the available source evidence or void this review. Previously claimed, now ineligible entries are not silently included.</p>}
        <h3>Observed external report and bank totals</h3><div className={styles.form}>
          <label>Gross received ($)<input name="received" inputMode="decimal" defaultValue={dollars(batch?.receivedCents)} placeholder="0.00" required /></label>
          <label>Returns / reversals ($)<input name="returned" inputMode="decimal" defaultValue={dollars(batch?.returnedCents)} placeholder="0.00" required /></label>
          <label>Documented fees ($)<input name="fees" inputMode="decimal" defaultValue={dollars(batch?.feeCents)} placeholder="0.00" required /></label>
          <label>Actual signed bank movement ($)<input name="bankNet" inputMode="decimal" defaultValue={dollars(batch?.bankNetCents)} placeholder="Negative for withdrawal" required /></label>
          <label>Independent evidence / report locator<textarea name="evidence" minLength={5} maxLength={1000} required defaultValue={batch?.evidence ?? ""} /></label>
          <label>Differences or correction follow-up<textarea name="note" maxLength={1000} defaultValue={batch?.note ?? ""} required={Boolean(batch)} /></label>
        </div><p><label className={styles.check}><input name="confirmed" type="checkbox" required /> I checked every selected transaction, its tender, the independent settlement report and the distinct actual bank movement. No funds are being moved by this action.</label></p>
        <button type="submit" className={styles.primary} disabled={!candidates.length}>{busy ? "Saving…" : "Save evidence review"}</button></fieldset>
      </form>
      {batch && <><h3>Last recorded comparison</h3><Comparison row={batch.comparison} />{batch.state === "ACTIVE" && <details><summary>Void this review</summary><form onSubmit={event => { event.preventDefault(); const form = new FormData(event.currentTarget); void send({ action: "VOID", key: batch.key, expectedId: batch.id, note: form.get("reason"), confirmEvidence: form.get("confirm") === "on" }); }}><fieldset className={styles.settlementFieldset} disabled={busy}><label>Why void this evidence?<textarea name="reason" minLength={5} maxLength={1000} required /></label><p><label className={styles.check}><input name="confirm" type="checkbox" required /> Retain history and release the batch&apos;s transaction and deposit claims for correction.</label></p><button type="submit">Void review</button></fieldset></form></details>}</>}
      {feedback && <p role="status" className={feedback.success ? styles.notice : styles.warning}>{feedback.text}</p>}
    </section>
    {data.excluded.length > 0 && <section className={styles.panel}><h2>Source exceptions ({data.excluded.length})</h2><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Effective date</th><th>Reference</th><th>Why unavailable</th></tr></thead><tbody>{data.excluded.map(row => <tr key={row.id}><td>{row.date}</td><td>{row.reference}</td><td>{row.reason}</td></tr>)}</tbody></table></div></section>}
    <section className={styles.panel}><details><summary>Recorded review history ({data.historyCount})</summary>{data.history.map(row => <details key={row.id}><summary>{formatWhen(row.recordedAt)} · {row.batchReference} · {row.state === "VOIDED" ? "Voided" : row.comparison.status}</summary><p>Reviewer {row.userId ?? "Unknown"} · Source {row.evidence} · Bank line {row.bankReference}</p><p>{row.note}</p><Comparison row={row.comparison} /><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Source</th><th>Account / entry reference</th><th>Type</th><th>Recorded amount</th></tr></thead><tbody>{row.entries.map(e => <tr key={e.key}><td>{e.origin}</td><td>{e.accountRef} / {e.reference}</td><td>{e.type}</td><td>{formatCents(e.amountCents)}</td></tr>)}</tbody></table></div></details>)}{data.historyCount > data.history.length && <p>Showing the most recent {data.history.length} reviews; older evidence remains in the audit journal.</p>}</details></section>
  </>;
}

function Comparison({ row }: { row: Data["batches"][number]["comparison"] }) {
  return <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Expected gross</th><th>Expected returns</th><th>Expected net after recorded fees</th><th>Gross difference</th><th>Returns difference</th><th>Net bank difference</th><th>External report arithmetic difference</th></tr></thead><tbody><tr>{[row.expectedReceivedCents, row.expectedReturnedCents, row.expectedNetCents, row.receivedVarianceCents, row.returnedVarianceCents, row.netVarianceCents, row.bankArithmeticVarianceCents].map((v, i) => <td key={i}>{formatCents(v)}</td>)}</tr></tbody></table></div>;
}
