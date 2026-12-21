"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { getStandaloneAccountingDraft } from "../server/standalone-accounting-service";
import { STANDALONE_TENDER_LABEL, type StandaloneTender } from "../domain/standalone-close";
import { formatCents } from "../domain/money-dates";
import { callCollections, formatWhen, label } from "./client-api";
import { shadowAccounts, isShadowCode } from "@/lib/accounting-console/shadow-journal";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getStandaloneAccountingDraft>>;
const chart = (code: string | undefined) => code && isShadowCode(code) ? `${code} - ${shadowAccounts[code]}` : "Not mapped";
const accounts = () => <><option value="">Choose account</option>{Object.entries(shadowAccounts).map(([code,name]) => <option key={code} value={code}>{code} - {name}</option>)}</>;
const tender = (source: string) => STANDALONE_TENDER_LABEL[source.replace(/^STANDALONE_/, "") as StandaloneTender] ?? label(source);
const category = (c: Data["categories"][number]) => `${label(c.accountType)} / ${label(c.calcMethod)} / ${tender(c.source)} / ${label(c.type)} / ${label(c.bucket)}${c.type === "RETURNED_PAYMENT" ? ` (original: ${tender(c.key.split(":")[4].split("/")[0])})` : ""}`;

export function StandaloneAccountingScreen({ data, today, invalidDate }: { data: Data; today: string; invalidDate: boolean }) {
  const router = useRouter(), [editing, setEditing] = useState<string | null>(null), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const selected = data.categories.find(c => c.key === editing);
  return <>
    <div className={styles.actions}>
      <form method="GET" action="/collections/standalone-accounting" className={styles.actions}><label>Business date <input type="date" name="date" max={today} defaultValue={data.date} required/></label><button type="submit">View day</button></form>
      <Link className={styles.button} href={`/collections/standalone-close?date=${data.date}`}>Standalone daily close</Link>
      <Link className={styles.button} href={`/collections/accounting?date=${data.date}`}>Imported accounting</Link>
    </div>
    {invalidDate && <p className={styles.warning} role="alert">Invalid or future date. Showing today.</p>}
    <p className={styles.warning}>Internal draft only. The existing financial system remains authoritative during parallel testing. Do not combine this standalone worksheet with imported accounting, upload it to QuickBooks, or treat it as a receipt, settlement or approved financial journal.</p>
    <section className={styles.panel}><h2>Readiness</h2><div className={styles.actions}>
      <span>{data.entryCount} standalone entries</span><span>{data.attachedCount} attached entries excluded</span><span>{data.categories.length - data.journal.unmapped.length} of {data.categories.length} categories mapped</span>
      <span className={`${styles.chip} ${data.closeMatched ? styles.chipGood : styles.chipWarn}`}>{data.closeMatched ? "Current matched daily review" : data.closeStale ? "Daily review stale" : "Daily review required"}</span><span className={`${styles.chip} ${data.ready ? styles.chipGood : styles.chipWarn}`}>{data.ready ? "Draft ready" : "Export blocked"}</span>
    </div>
    {!data.entryCount && <p>No open standalone evidence on this date. This does not prove that no customer paid.</p>}
    {data.mappingFrozenReason && <p className={styles.warning}>{data.mappingFrozenReason} <Link href="/collections/period-control">View posting freeze</Link></p>}
    {data.blockers.length > 0 && <><h3>Review required</h3><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Evidence</th><th>Reason</th></tr></thead><tbody>{data.blockers.map((b,i) => <tr key={`${b.entryId}:${i}`}><td>{data.openingByEntry[b.entryId] ? <Link href={`/collections/openings?openingId=${encodeURIComponent(data.openingByEntry[b.entryId])}`}>{b.entryId}</Link> : b.entryId}</td><td>{b.reason}</td></tr>)}</tbody></table></div></>}
    </section>
    <section className={styles.panel}><h2>Accountant-approved mappings</h2><p className={styles.muted}>Replay uses signed terms and the original allocation policy. Fixed-payment installments are not assumed to split into income and principal. Return reallocations require individual review. Approve the actual treatment; no GL accounts are guessed.</p>
      {data.categories.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Category</th><th>Amount</th><th>Debit</th><th>Credit</th><th>Action</th></tr></thead><tbody>{data.categories.map(c => <tr key={c.key}><td>{category(c)}</td><td>{formatCents(c.amountCents)}<br/><small>{c.count} component(s)</small></td><td>{chart(c.mapping?.debit)}</td><td>{chart(c.mapping?.credit)}</td><td><button type="button" disabled={busy || Boolean(data.mappingFrozenReason || c.latest && c.latest.effectiveFrom > data.date)} aria-expanded={editing === c.key} onClick={() => setEditing(editing === c.key ? null : c.key)}>{editing === c.key ? "Close" : c.mapping ? "Revise" : "Map accounts"}</button>{c.latest && c.latest.effectiveFrom > data.date && <small> Later approval exists.</small>}{c.history.length > 0 && <details><summary>Approvals</summary>{c.history.map(h => <p key={h.id}><small>{h.effectiveFrom}: {chart(h.debit)} / {chart(h.credit)} · {h.evidence} · {formatWhen(h.recordedAt)}</small></p>)}</details>}</td></tr>)}</tbody></table></div> : <p>No verified supported components to map.</p>}
      {selected && <form key={selected.key} className={styles.form} style={{marginTop: 12}} onSubmit={async event => {
        event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setFeedback(null);
        try { const result = await callCollections<{message: string}>("/api/collections/standalone-accounting", { action: "MAP", date: data.date, key: selected.key, token: data.token, expectedMappingId: selected.latest?.id ?? null, debit: form.get("debit"), credit: form.get("credit"), evidence: form.get("evidence"), confirmAccountant: form.get("approved") === "on" }); setFeedback({ok: true, text: result.message}); setEditing(null); router.refresh(); }
        catch (error) { setFeedback({ok: false, text: error instanceof Error ? error.message : "Could not record the approval."}); }
        finally { setBusy(false); }
      }}>
        <h3 className={styles.wide}>{category(selected)}</h3><label>Debit<select name="debit" required defaultValue={selected.mapping?.debit ?? ""}>{accounts()}</select></label><label>Credit<select name="credit" required defaultValue={selected.mapping?.credit ?? ""}>{accounts()}</select></label>
        <label className={styles.wide}>Accountant and approval reference<textarea name="evidence" minLength={5} maxLength={1000} required/></label><label className={styles.wide}><input type="checkbox" name="approved" required/> Accountant confirmed these exact accounts and treatment.</label><div className={styles.actions}><button className={styles.primary} disabled={busy || Boolean(data.mappingFrozenReason)}>Record approval from {data.date}</button><button type="button" onClick={() => setEditing(null)}>Cancel</button></div>
      </form>}
    </section>
    <section className={styles.panel}><h2>Journal preview</h2><p className={styles.muted}>Preview shows mapped components only. The complete export requires all amounts and allocations to match without blockers.</p><div className={styles.actions}><strong>Debits {formatCents(data.journal.debitCents)}</strong><strong>Credits {formatCents(data.journal.creditCents)}</strong><span>{data.journal.lines.length} lines</span></div>
      {data.journal.lines.length > 0 && <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Account</th><th>Evidence</th><th>Debit</th><th>Credit</th></tr></thead><tbody>{data.journal.lines.slice(0,50).map((line,i) => <tr key={`${line.entryId}:${line.key}:${i}`}><td>{chart(line.account)}</td><td>{line.entryId}</td><td>{formatCents(line.debitCents)}</td><td>{formatCents(line.creditCents)}</td></tr>)}</tbody></table>{data.journal.lines.length > 50 && <p>First 50 lines shown. The eligible file includes all lines.</p>}</div>}
      <label style={{display: "flex", alignItems: "center", margin: "12px 0"}}><input type="checkbox" disabled={!data.ready || busy} checked={confirm} onChange={e => setConfirm(e.target.checked)}/> I understand this is internal review evidence only, not for posting or combining.</label>
      <button className={styles.primary} disabled={!data.ready || !confirm || busy} onClick={async () => {
        setBusy(true); setFeedback(null);
        try { const response = await fetch("/api/collections/standalone-accounting", {method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({action: "EXPORT", date: data.date, token: data.token, confirmShadow: true})}); if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error.error ?? "Draft unavailable."); } const url = URL.createObjectURL(await response.blob()), a = document.createElement("a"); a.href = url; a.download = `standalone-shadow-gl-${data.date}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setFeedback({ok: true, text: "Internal draft downloaded; nothing posted."}); }
        catch (error) { setFeedback({ok: false, text: error instanceof Error ? error.message : "Draft unavailable."}); } finally { setBusy(false); setConfirm(false); }
      }}>Download standalone shadow draft</button>
    </section>
    {feedback && <p role={feedback.ok ? "status" : "alert"} className={feedback.ok ? styles.muted : styles.warning}>{feedback.text}</p>}
  </>;
}
