"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { PAYMENT_TENDERS } from "../domain/payment-posting";
import { formatCents } from "../domain/money-dates";
import type { getReceiptClose } from "../server/receipt-close-service";
import { callCollections, formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getReceiptClose>>;
const subscribeToHydration = () => () => {};
const statusLabel = { RECONCILED: "Reconciled", DIFFERENCES: "Open · differences", EVIDENCE_REVIEW: "Open · evidence review", PENDING_ACKNOWLEDGMENT: "Open · pending acknowledgment" };
export function ReceiptCloseScreen({ data }: { data: Data }) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const latest = data.latest;
  const reconciled = !data.stale && latest?.status === "RECONCILED";
  const register = `/collections/payments?from=${data.date}&to=${data.date}`;
  return <>
    <section className={styles.panel}>
      <div className={styles.actions}><h2>Receipt reconciliation</h2><span className={`${styles.chip} ${reconciled ? styles.chipGood : styles.chipWarn}`}>{data.stale ? "Review required · activity changed" : latest ? statusLabel[latest.status] : "Open"}</span><Link className={styles.button} href={register}>Payment register</Link><Link className={styles.button} href="/collections/settlement">Settlement</Link></div>
      <div className={styles.actions}><strong>{formatCents(data.grossCents)} received ({data.receivedCount})</strong><span>Pending application: {formatCents(data.pendingCents)} ({data.pendingCount})</span><span>Reported only: {data.reportedCount}</span><span>Voided: {data.voidCount}</span></div>
      {data.reviewCount > 0 && <p className={styles.warning}>{data.reviewCount} payment records need evidence review. Resolve these before closing.</p>}
      {data.reversedCount > 0 && <p className={styles.warning}>{data.reversedCount} ledger reversals included in pending application. A ledger reversal does not establish a cash refund.</p>}
      <p className={styles.muted}>Compare recorded receipts with independent gross receipt totals for this payment date. Direct ledger-only payments are reviewed separately in Ledger review; do not count the same funds twice.</p>
      <form method="post" onSubmit={async e => {
        e.preventDefault(); const form = new FormData(e.currentTarget); setBusy(true); setMessage(null);
        try {
          const result = await callCollections<{ message: string }>("/api/collections/daily-close", { action: "SAVE_RECEIPT_CLOSE", date: data.date, fingerprint: data.fingerprint, expectedReviewId: latest?.id ?? null, observations: data.totals.map(t => ({ tender: t.tender, amount: form.get(t.tender) })), evidence: form.get("evidence"), note: form.get("note"), confirmEvidence: form.get("confirm") === "on", confirmBlankZero: form.get("zero") === "on", acknowledgePending: form.get("acknowledge") === "on" });
          setMessage({ text: result.message, ok: true }); router.refresh();
        } catch (err) { setMessage({ text: err instanceof Error ? err.message : "Could not save receipt review.", ok: false }); } finally { setBusy(false); }
      }}>
        <fieldset disabled={!hydrated} style={{ display: "contents" }}>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Payment method</th><th>Recorded receipts</th><th>Observed gross funds ($)</th><th>Last reviewed difference</th></tr></thead><tbody>{data.totals.map(t => {
          const previous = latest?.observations.find(o => o.tender === t.tender);
          return <tr key={t.tender}><th scope="row">{PAYMENT_TENDERS[t.tender].label}</th><td>{formatCents(t.amountCents)} ({t.count})</td><td><input aria-label={`${PAYMENT_TENDERS[t.tender].label} observed funds`} name={t.tender} inputMode="decimal" maxLength={13} defaultValue={previous ? (previous.amountCents / 100).toFixed(2) : ""} /></td><td>{previous && !data.stale ? formatCents(previous.amountCents - t.amountCents) : "—"}</td></tr>;
        })}</tbody></table></div>
        <div className={styles.form} style={{ marginTop: 12 }}>
          <label className={styles.wide}>Independent evidence reference<textarea name="evidence" minLength={5} maxLength={1000} defaultValue={latest?.evidence} required /></label>
          <label className={styles.wide}>Exception and follow-up (if needed)<textarea name="note" maxLength={1000} defaultValue={latest?.note} /></label>
          <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input type="checkbox" name="zero" /> I checked blank methods and confirm zero funds.</label>
          <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input type="checkbox" name="confirm" required /> I checked independent receipt evidence for this day.</label>
          {data.pendingCount > 0 && <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input type="checkbox" name="acknowledge" /> Carry forward pending applications ({data.pendingCount}); recorded funds remain available for review.</label>}
          <div className={styles.actions}><button className={styles.primary} disabled={busy || !hydrated}>{busy ? "Saving…" : "Save receipt reconciliation"}</button></div>
          {message && <p className={message.ok ? styles.muted : styles.warning} role={message.ok ? "status" : "alert"}>{message.text}</p>}
        </div>
        </fieldset>
      </form>
    </section>
    <section className={styles.panel}><h2>Review history</h2>{data.history.length ? data.history.map(h => <details key={h.id}><summary>{formatWhen(h.recordedAt)} · {h.recordedBy} · {statusLabel[h.status]}{h.fingerprint !== data.fingerprint ? " (superseded)" : ""}</summary><p>Evidence: {h.evidence}</p>{h.note && <p>Follow-up: {h.note}</p>}<p>Pending application: {formatCents(h.pendingCents)} ({h.pendingCount})</p>{h.comparison && <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Method</th><th>Recorded</th><th>Observed</th><th>Difference</th></tr></thead><tbody>{h.comparison.map(r => <tr key={r.tender}><th scope="row">{PAYMENT_TENDERS[r.tender].label}</th><td>{formatCents(r.amountCents)} ({r.count})</td><td>{formatCents(r.observedCents)}</td><td>{formatCents(r.differenceCents)}</td></tr>)}</tbody></table></div>}</details>) : <p className={styles.muted}>No reviews for this date.</p>}</section>
  </>;
}
