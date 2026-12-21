"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { getAccountingDraft } from "../server/accounting-draft-service";
import { formatCents } from "../domain/money-dates";
import { callCollections, formatWhen, label } from "./client-api";
import { shadowAccounts, isShadowCode } from "@/lib/accounting-console/shadow-journal";
import { CLOSE_SOURCE_LABEL, type CloseSource } from "../domain/daily-close";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getAccountingDraft>>;
const accountLabel = (code: string | undefined) => code && isShadowCode(code) ? `${code} - ${shadowAccounts[code]}` : "-";
const accountOptions = () => <><option value="">Choose account</option>{Object.entries(shadowAccounts).map(([code,name]) => <option key={code} value={code}>{code} - {name}</option>)}</>;
export function AccountingDraftScreen({ data, today, invalidDate }: { data: Data; today: string; invalidDate?: boolean }) {
  const router = useRouter(), [editing, setEditing] = useState<string | null>(null), [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const selected = data.categories.find(c => c.key === editing);
  const title = (c: Data["categories"][number]) => `${label(c.accountType)} / ${label(c.calcMethod)} / ${CLOSE_SOURCE_LABEL[c.source as CloseSource] ?? label(c.source)} / ${label(c.type)} / ${label(c.bucket)}${c.type === "PAYMENT_REVERSAL" || c.type === "RETURNED_PAYMENT" ? ` (${c.key.split(":")[4].replaceAll("_", " ")})` : ""}`;
  return <>
    <div className={styles.actions}>
      <form action="/collections/accounting" method="GET" className={styles.actions}><label>Business date <input type="date" name="date" max={today} defaultValue={data.date} required /></label><button type="submit">View day</button></form>
      <Link href={`/collections/daily-close?date=${data.date}`} className={styles.button}>Daily close</Link>
    </div>
    {invalidDate && <p role="alert" className={styles.warning}>Invalid or future date. Showing today.</p>}
    <p className={styles.warning}>Internal shadow draft only. The existing financial system remains authoritative. These are proposed paired lines from recorded ledger activity, not proof of settlement, tax treatment, QuickBooks import or authorization to post.</p>
    <section className={styles.panel}><h2>Accounting readiness</h2><div className={styles.actions}>
      <span>{data.entryCount} ledger entries</span><span>{data.categories.length - data.journal.unmapped.length} of {data.categories.length} categories mapped</span>
      <span className={`${styles.chip} ${data.closeMatched ? styles.chipGood : styles.chipWarn}`}>{data.closeMatched ? "Current daily review matched" : data.closeStale ? "Daily review stale" : "Daily review needed"}</span>
      <span className={`${styles.chip} ${data.ready ? styles.chipGood : styles.chipWarn}`}>{data.ready ? "Internal draft ready" : "Export blocked"}</span>
    </div>
    {!data.entryCount && <p>No recorded activity on this date. This is not proof that there were no customer payments.</p>}
    {data.blockers.length > 0 && <><h3>Entries requiring review ({data.blockers.length})</h3><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Ledger entry</th><th scope="col">Reason</th></tr></thead><tbody>{data.blockers.map((b,i) => <tr key={`${b.entryId}:${i}`}><td>{b.accountId ? <Link href={`/collections/accounts/${b.accountId}?view=ledger`}>{b.entryId}</Link> : b.entryId}</td><td>{b.reason}</td></tr>)}</tbody></table></div></>}
    </section>
    <section className={styles.panel}><h2>Accountant-approved GL mappings</h2><p className={styles.muted}>Choose exact debit and credit accounts from the Accounting Console chart, confirmed by your accountant. No accounts are prefilled or guessed. If the chart lacks a required account, pause and request a chart extension. Each approval is effective from this business date and versioned; prior drafts retain their exact mapping revisions. Payment installments do not establish principal/interest splits unless recorded. For returned payments, confirm the inverse or approved return-clearing treatment; a balanced pair alone does not establish accounting correctness.</p>
    {data.categories.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Category</th><th scope="col">Components</th><th scope="col">Amount</th><th scope="col">Debit account</th><th scope="col">Credit account</th><th scope="col">Action</th></tr></thead><tbody>
    {data.categories.map(c => <tr key={c.key}><td>{title(c)}</td><td>{c.count}</td><td>{formatCents(c.amountCents)}</td><td>{accountLabel(c.mapping?.debit)}</td><td>{accountLabel(c.mapping?.credit)}</td><td>
      {c.mapping && <small>From {c.mapping.effectiveFrom} · {c.revisionCount} revision(s)<br/></small>}
      <button type="button" disabled={busy || Boolean(c.latest && c.latest.effectiveFrom > data.date)} aria-expanded={editing === c.key} onClick={() => setEditing(editing === c.key ? null : c.key)}>{editing === c.key ? "Close" : c.mapping ? "Revise" : "Map accounts"}</button>
      {c.latest && c.latest.effectiveFrom > data.date && <small> Later mapping exists. Review {c.latest.effectiveFrom}.</small>}
      {c.history.length > 0 && <details><summary>Approvals</summary>{c.history.map(h => <div key={h.id}><small>Effective {h.effectiveFrom}: {accountLabel(h.debit)} / {accountLabel(h.credit)} · {h.evidence} · {formatWhen(h.recordedAt)}</small></div>)}</details>}
    </td></tr>)}
    </tbody></table></div> : <p>No supported categories to map on this day.</p>}
    {selected && <form key={selected.key} className={styles.form} style={{ marginTop: 12 }} onSubmit={async event => {
      event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true); setFeedback(null);
      try {
        const result = await callCollections<{message: string}>("/api/collections/accounting", { action: "MAP", date: data.date, key: selected.key, token: data.token, expectedMappingId: selected.latest?.id ?? null, debit: form.get("debit"), credit: form.get("credit"), evidence: form.get("evidence"), confirmAccountant: form.get("approved") === "on" });
        setFeedback({ ok: true, text: result.message }); setEditing(null); router.refresh();
      } catch (error) { setFeedback({ ok: false, text: error instanceof Error ? error.message : "Mapping could not be saved." }); }
      finally { setBusy(false); }
    }}>
      <h3 className={styles.wide}>{title(selected)}</h3>
      {selected.mapping && <p className={styles.wide}>Prior approval: {selected.mapping.evidence} ({formatWhen(selected.mapping.recordedAt)})</p>}
      <label>Debit GL account<select name="debit" defaultValue={selected.mapping?.debit ?? ""} required>{accountOptions()}</select></label>
      <label>Credit GL account<select name="credit" defaultValue={selected.mapping?.credit ?? ""} required>{accountOptions()}</select></label>
      <label className={styles.wide}>Accountant name and approval reference<textarea name="evidence" required minLength={5} maxLength={1000}/></label>
      <label className={styles.wide} style={{ display: "flex", alignItems: "center" }}><input name="approved" type="checkbox" required/> Accountant confirmed these accounts and exact category treatment.</label>
      <div className={styles.actions}><button className={styles.primary} disabled={busy}>Record approval from {data.date}</button><button type="button" onClick={() => setEditing(null)}>Cancel</button></div>
    </form>}
    </section>
    <section className={styles.panel}><h2>Paired draft preview</h2><p className={styles.muted}>Preview covers mapped components only; export requires all entries mapped without blockers and a current matched daily review.</p>
      <div className={styles.actions}><strong>Debits {formatCents(data.journal.debitCents)}</strong><strong>Credits {formatCents(data.journal.creditCents)}</strong><span>{data.journal.lines.length} paired lines</span></div>
      {data.journal.lines.length > 0 && <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">GL account</th><th scope="col">Ledger entry</th><th scope="col">Debit</th><th scope="col">Credit</th></tr></thead><tbody>{data.journal.lines.slice(0,50).map((line,i) => <tr key={`${line.entryId}:${line.key}:${i}`}><td>{accountLabel(line.account)}</td><td>{line.entryId}</td><td>{formatCents(line.debitCents)}</td><td>{formatCents(line.creditCents)}</td></tr>)}</tbody></table>{data.journal.lines.length > 50 && <p>Showing first 50 lines; complete dataset is in the eligible export.</p>}</div>}
      <label style={{ display: "flex", alignItems: "center", margin: "12px 0" }}><input type="checkbox" disabled={!data.ready || busy} checked={confirm} onChange={e => setConfirm(e.target.checked)}/> I understand this CSV is for accountant review only, not posting.</label>
      <button className={styles.primary} disabled={!data.ready || !confirm || busy} onClick={async () => {
        setBusy(true); setFeedback(null);
        try {
          const response = await fetch("/api/collections/accounting", { method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({ action: "EXPORT", date: data.date, token: data.token, confirmShadow: true }) });
          if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error.error ?? "Draft export unavailable."); }
          const url = URL.createObjectURL(await response.blob()), a = document.createElement("a"); a.href = url; a.download = `shadow-gl-review-${data.date}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
          setFeedback({ ok: true, text: "Internal draft downloaded. Nothing was posted." });
        } catch (error) { setFeedback({ ok: false, text: error instanceof Error ? error.message : "Draft unavailable." }); }
        finally { setBusy(false); setConfirm(false); }
      }}>Download shadow accounting draft</button>
    </section>
    {feedback && <p className={feedback.ok ? styles.muted : styles.warning} role={feedback.ok ? "status" : "alert"}>{feedback.text}</p>}
  </>;
}
