"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CLOSE_SOURCE_LABEL } from "../domain/daily-close";
import { TENDER_SOURCES, tenderKey, tenderVariance, type TenderSource } from "../domain/cashier-evidence";
import { formatCents } from "../domain/money-dates";
import type { getDailyClose } from "../server/daily-close-service";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getDailyClose>>;
const dollars = (amount: number | undefined) => amount === undefined ? "" : (amount / 100).toFixed(2);

export function CashierEvidenceScreen({ data }: { data: Data }) {
  const router = useRouter(), evidence = data.cashier;
  const [source, setSource] = useState<TenderSource>("CASH_DRAWER");
  const [cashierId, setCashierId] = useState("");
  const [noActivity, setNoActivity] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const key = tenderKey(source, source === "CASH_DRAWER" && !noActivity ? cashierId || null : null);
  const prior = (source !== "CASH_DRAWER" || noActivity || cashierId) ? evidence.rows.find(row => row.key === key) : undefined;
  const activePrior = prior?.voided ? undefined : prior;
  const name = (id: string | null) => id ? evidence.cashiers.find(c => c.id === id)?.name ?? "Former cashier" : "";
  const label = (row: typeof evidence.rows[number]) => CLOSE_SOURCE_LABEL[row.source] + (row.cashierId ? ` · ${name(row.cashierId)}` : row.noActivity ? " · No activity" : "");
  async function submit(payload: Record<string, unknown>) {
    setBusy(true); setFeedback(null);
    try {
      const result = await callCollections<{ message: string }>("/api/collections/daily-close", { date: data.date, expectedEvidenceId: prior?.id ?? null, ...payload });
      setFeedback({ ok: true, text: result.message }); router.refresh();
    } catch (e) { setFeedback({ ok: false, text: e instanceof Error ? e.message : "Could not save tender evidence." }); }
    finally { setBusy(false); }
  }
  const amount = (field: string, text: string, value: number | undefined) =>
    <label>{text}<input name={field} inputMode="decimal" maxLength={14} defaultValue={dollars(value)} required /></label>;
  return <>
    <section className={styles.panel} aria-labelledby="tender-list">
      <h2 id="tender-list">Tender evidence</h2>
      <p className={styles.muted}>Record actual count sheets and statement evidence that you have independently checked. This creates no payment, deposit, receipt or change to customer balances.</p>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Source / cashier</th><th scope="col">Credits</th><th scope="col">Returns</th><th scope="col">Variance</th><th scope="col">Reference</th><th scope="col">Action</th></tr></thead>
        <tbody>{evidence.rows.filter(row => !row.voided).map(row => <tr key={row.id}><th scope="row">{label(row)}</th><td>{formatCents(row.receivedCents)}</td><td>{formatCents(row.reversedCents)}</td>
          <td className={tenderVariance(row) ? styles.reasonDanger : undefined}>{formatCents(tenderVariance(row))}</td><td>{row.reference}</td>
          <td><button type="button" disabled={busy} onClick={() => { setSource(row.source); setCashierId(row.cashierId ?? ""); setNoActivity(row.noActivity); setFeedback(null); document.getElementById("tender-form")?.scrollIntoView({ block: "nearest" }); }}>Review / correct</button></td></tr>)}</tbody>
      </table></div>
      {!evidence.rows.some(row => !row.voided) && <p>No tender evidence recorded for this date.</p>}
    </section>
    <section className={styles.panel} id="tender-form" aria-labelledby="tender-title">
      <h2 id="tender-title">{activePrior ? "Correct tender evidence" : "Record tender evidence"}</h2>
      <div className={styles.form}>
        <label>Source<select value={source} onChange={e => { setSource(e.target.value as TenderSource); setNoActivity(false); setCashierId(""); }}>{TENDER_SOURCES.map(s => <option key={s} value={s}>{CLOSE_SOURCE_LABEL[s]}</option>)}</select></label>
        <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}>
          <input type="checkbox" checked={noActivity} onChange={e => setNoActivity(e.target.checked)} />{source === "CASH_DRAWER" ? "Checked: no drawers were used for this day" : "Checked: no activity for this source"}
        </label>
        {source === "CASH_DRAWER" && !noActivity && <label>Cashier<select value={cashierId} onChange={e => setCashierId(e.target.value)}><option value="">Choose cashier</option>{evidence.cashiers.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}{cashierId && !evidence.cashiers.some(c => c.id === cashierId) && <option value={cashierId}>Former cashier</option>}</select></label>}
      </div>
      <form key={`${source}:${cashierId}:${noActivity}:${prior?.id ?? "new"}`} onSubmit={event => {
        event.preventDefault(); const form = new FormData(event.currentTarget);
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        if (submitter?.getAttribute("value") === "void") {
          void submit({ action: "VOID_TENDER", key, note: form.get("note"), confirmEvidence: form.get("confirm") === "on" }); return;
        }
        void submit({ action: "SAVE_TENDER", source, cashierId, noActivity, reference: form.get("reference"), note: form.get("note"), confirmEvidence: form.get("confirm") === "on",
          received: form.get("received"), reversed: form.get("reversed"), opening: form.get("opening"), closing: form.get("closing"), transfersIn: form.get("transfersIn"), transfersOut: form.get("transfersOut"), fee: form.get("fee"), settled: form.get("settled") });
      }}>
        <div className={styles.form}>
          {!noActivity && <>
            {source === "CASH_DRAWER" && amount("opening", "Opening count ($)", activePrior?.openingCents)}
            {amount("received", "Receipts received ($)", activePrior?.receivedCents)}
            {amount("reversed", "Returns / refunds ($)", activePrior?.reversedCents)}
            {source === "CASH_DRAWER" ? <>
              {amount("transfersIn", "Other drawer additions ($)", activePrior?.transfersInCents)}
              {amount("transfersOut", "Deposits / handoffs removed ($)", activePrior?.transfersOutCents)}
              {amount("closing", "Closing count ($)", activePrior?.closingCents)}
            </> : <>
              {amount("fee", "Fees for this settlement group ($)", activePrior?.feeCents)}
              {amount("settled", "Net amount evidenced for same group ($)", activePrior?.settledCents)}
              <p className={styles.wide + " " + styles.muted}>Use net evidence for the same receipts and returns; do not compare unrelated bank deposits or later batches.</p>
            </>}
          </>}
          <label className={styles.wide}>Count-sheet / report reference<input name="reference" maxLength={200} minLength={3} defaultValue={activePrior?.reference} required /></label>
          <label className={styles.wide}>Explanation / handoff reference (required for differences, corrections or voiding)<textarea name="note" maxLength={1000} defaultValue={activePrior?.note}/></label>
          <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input type="checkbox" name="confirm" required /> I reviewed the independent evidence for this business date.</label>
          <div className={styles.actions}><button className={styles.primary} disabled={busy || (source === "CASH_DRAWER" && !noActivity && !cashierId)}>{busy ? "Saving…" : activePrior ? "Save correction" : "Save tender evidence"}</button>
            {activePrior && <button type="submit" value="void" disabled={busy}>Void evidence</button>}</div>
          {feedback && <p className={feedback.ok ? styles.muted : styles.warning} role={feedback.ok ? "status" : "alert"}>{feedback.text}</p>}
        </div>
      </form>
    </section>
    <section className={styles.panel} aria-labelledby="tender-history">
      <h2 id="tender-history">Evidence history</h2>
      {evidence.tenderHistoryCount > 50 && <p className={styles.muted}>Showing latest 50 of {evidence.tenderHistoryCount} records.</p>}
      {evidence.tenderHistory.map(row => <details key={row.id}><summary>{formatWhen(row.recordedAt)} · {row.recordedBy} · {label(row)}{row.voided ? " (voided)" : ""}</summary><p>Reference: {row.reference}. Gross credits: {formatCents(row.receivedCents)}. Returns: {formatCents(row.reversedCents)}. Variance: {formatCents(tenderVariance(row))}.</p>{row.note && <p>{row.note}</p>}</details>)}
      {!evidence.tenderHistoryCount && <p>No evidence history yet.</p>}
    </section>
  </>;
}

export function ShadowSealScreen({ data }: { data: Data }) {
  const router = useRouter(), d = data.cashier;
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const reopening = d.seal?.state === "SEALED" && d.sealStatus === "SEALED";
  const label = d.sealStatus === "STALE" ? "Seal stale – activity or evidence changed" : d.sealStatus === "SEALED" ? "Shadow review sealed" : d.sealStatus === "REOPENED" ? "Reopened" : "Open";
  const unclassified = data.totals.some(row => ["IMPORT", "SYSTEM", "MANUAL"].includes(row.source) && (row.receivedCents || row.reversedCents));
  return <section className={styles.panel} aria-labelledby="seal-title">
    <h2 id="seal-title">{label}</h2>
    <p className={styles.warning}>Sealing records a point-in-time shadow review only. It does not lock the ledger or certify deposits. Later activity, evidence or review revisions invalidate the seal. The existing financial system remains authoritative during parallel testing.</p>
    {unclassified && <p className={styles.warning}>Imported, manual and system entries have unverified settlement methods; their numerical review does not establish tender or bank settlement.</p>}
    <div className={styles.actions}>
      <span className={styles.chip}>{data.latest?.status === "MATCHED" && !data.stale ? "Daily totals matched" : "Daily review requires attention"}</span>
      <Link href={`/collections/daily-close?date=${data.date}&view=review`}>Review observed totals</Link>
      <Link href={`/collections/daily-close?date=${data.date}&view=evidence`}>Review tender evidence</Link>
    </div>
    <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Tender</th><th scope="col">Evidence records</th><th scope="col">Credits</th><th scope="col">Returns</th><th scope="col">Status</th></tr></thead><tbody>
      {d.coverage.map(row => <tr key={row.source}><th scope="row">{CLOSE_SOURCE_LABEL[row.source]}</th><td>{row.recordCount}</td><td>{formatCents(row.receivedCents)}</td><td>{formatCents(row.reversedCents)}</td><td>{row.complete ? "Matches observed review" : !row.recordCount ? "Missing evidence" : !row.consistent ? "Count / settlement difference" : "Does not match observed review"}</td></tr>)}
    </tbody></table></div>
    <form onSubmit={async event => {
      event.preventDefault(); const form = new FormData(event.currentTarget);
      const isReopen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "reopen";
      setBusy(true); setFeedback(null);
      try {
        const result = await callCollections<{ message: string }>("/api/collections/daily-close", { action: isReopen ? "REOPEN_SHADOW_DAY" : "SEAL_SHADOW_DAY", date: data.date,
          ledgerFingerprint: data.fingerprint, tenderFingerprint: d.fingerprint, expectedReviewId: data.latest?.id ?? null, expectedSealId: d.seal?.id ?? null, note: form.get("note"), confirmEvidence: form.get("confirm") === "on" });
        setFeedback({ ok: true, text: result.message }); router.refresh();
      } catch (e) { setFeedback({ ok: false, text: e instanceof Error ? e.message : "Could not save seal." }); }
      finally { setBusy(false); }
    }}>
      <div className={styles.form}>
        <label className={styles.wide}>Review note / reopening reason<textarea name="note" maxLength={1000} /></label>
        <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input type="checkbox" name="confirm" required /> I understand this is a snapshot, not the official financial close.</label>
        <div className={styles.actions}>{!reopening && <button className={styles.primary} disabled={busy || !d.canSeal}>Seal shadow review</button>}{d.seal?.state === "SEALED" && <button type="submit" value="reopen" disabled={busy}>Reopen shadow review</button>}</div>
        {feedback && <p className={feedback.ok ? styles.muted : styles.warning} role={feedback.ok ? "status" : "alert"}>{feedback.text}</p>}
      </div>
    </form>
    <h3>Seal history</h3>{d.seals.map(seal => <p key={seal.id}>{formatWhen(seal.recordedAt)} · {seal.recordedBy} · {seal.state === "SEALED" ? "Sealed" : "Reopened"}{seal.note && ` · ${seal.note}`}</p>)}{!d.seals.length && <p>No seals recorded.</p>}
  </section>;
}
