"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { SOURCE_EVIDENCE_LABELS, SOURCE_EVIDENCE_TYPES, inferredLedgerEntry } from "../domain/ledger-provenance";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import type { getSourceEvidenceWorksheet } from "../server/source-evidence";
import { callCollections, formatWhen, label, uploadAccountDocument } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getSourceEvidenceWorksheet>>;
type Row = Data["rows"][number];

export function SourceEvidenceScreen({ data }: { data: Data }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const post = async (row: Row, values: Record<string, unknown>) => {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await callCollections<{ message: string }>("/api/collections/reconciliation", { ...values, action: "SOURCE_EVIDENCE", accountId: row.transaction.accountId, transactionId: row.transaction.id, entryKey: row.entryKey, expectedEvidenceId: row.latest?.id ?? null });
      setMessage(result.message); router.refresh(); return true;
    } catch (err) { setError(err instanceof Error ? err.message : "Evidence could not be recorded."); return false; }
    finally { setBusy(false); }
  };
  const href = (show: string, page = 1) => `/collections/reconciliation?sheet=provenance&show=${show}&page=${page}${data.accountId ? `&accountId=${encodeURIComponent(data.accountId)}` : ""}`;
  return <section className={styles.panel} aria-labelledby="provenance-h">
    <h2 id="provenance-h">Transaction source evidence{data.accountName ? ` — ${data.accountName}` : ""}</h2>
    <p>Review the original source for ledger entries without a transaction reference. A manager-reviewed record documents provenance only; it does not verify settlement, move money, change balances, or clear a financial difference.</p>
    <nav className={styles.actions} aria-label="Source evidence filters">
      <Link className={styles.button} aria-current={data.show === "NEEDS_EVIDENCE" ? "page" : undefined} href={href("NEEDS_EVIDENCE")}>Needs evidence ({data.unresolved})</Link>
      <Link className={styles.button} aria-current={data.show === "ALL" ? "page" : undefined} href={href("ALL")}>All / history ({data.total})</Link>
      {data.accountId && <Link href="/collections/reconciliation?sheet=provenance">All accounts</Link>}
    </nav>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {message && <p role="status" className={styles.notice}>{message}</p>}
    {!data.rows.length ? <p className={styles.empty}>No entries in this view.</p> : <div className={styles.tableWrap}><table className={styles.table}>
      <thead><tr><th scope="col">Account</th><th scope="col">Ledger entry</th><th scope="col">Source evidence / next action</th></tr></thead>
      <tbody>{data.rows.map(row => <tr key={row.transaction.id}>
        <th scope="row"><Link href={`/collections/accounts/${row.account.id}?view=ledger`}>{row.account.buyerNameRaw}</Link><br/><small>{row.account.externalAccountId}{row.account.historical ? " · Historical account" : ""}</small></th>
        <td>{label(row.transaction.type)} · {formatCents(row.transaction.amountCents)}<br/>{formatDay(row.transaction.effectiveDate)}<br/><small>Source: {label(row.transaction.source)}<br/>Entry ID: {row.transaction.id}</small></td>
        <td><EvidenceCell key={`${row.entryKey}:${row.latest?.id ?? "new"}`} row={row} busy={busy} save={values => post(row, values)} /></td>
      </tr>)}</tbody>
    </table></div>}
    {data.pages > 1 && <nav className={styles.actions} aria-label="Source evidence pages">{data.page > 1 && <Link href={href(data.show, data.page - 1)}>Previous</Link>}<span>Page {data.page} of {data.pages}</span>{data.page < data.pages && <Link href={href(data.show, data.page + 1)}>Next</Link>}</nav>}
  </section>;
}

function EvidenceCell({ row, busy, save }: { row: Row; busy: boolean; save: (values: Record<string, unknown>) => Promise<boolean> }) {
  const [file, setFile] = useState<File | null>(null), [uploading, setUploading] = useState(false), [uploadError, setUploadError] = useState("");
  const [documentId, setDocumentId] = useState(""), [uploaded, setUploaded] = useState<Row["documents"]>([]);
  async function attach() {
    if (!file || uploading) return;
    setUploading(true); setUploadError("");
    try {
      const result = await uploadAccountDocument(row.transaction.accountId, file, "OTHER");
      setUploaded(previous => [...previous, { id: result.documentId, ownerId: row.transaction.accountId, fileName: file.name }]);
      setDocumentId(result.documentId); setFile(null);
    } catch (e) { setUploadError(e instanceof Error ? e.message : "File could not be attached."); }
    finally { setUploading(false); }
  }
  const tip = row.latest;
  const inferred = inferredLedgerEntry(row.transaction);
  const status = row.documented ? "Source reviewed" : inferred ? "Legacy inferred entry" : tip?.state === "WITHDRAWN" ? "Source review withdrawn" : tip ? "Source review stale" : "Needs source evidence";
  return <>
    <span className={`${styles.chip} ${row.documented ? styles.chipGood : styles.chipWarn}`}>{status}</span>
    {row.duplicateNativeReference && <p className={styles.warning}>The original source reference is also used on another account. Identify the distinct transaction or report row reference from the actual source.</p>}
    {inferred ? <p className={styles.warning}>Inferred history cannot be qualified by adding a reference. Review the actual transaction history and reconcile the ledger.</p> : !row.eligible ? <p className={styles.warning}>An existing reference or inconsistent audit history prevents a new source review. Review the account ledger and history.</p> : null}
    {tip?.state === "DOCUMENTED" && <div><small>{SOURCE_EVIDENCE_LABELS[tip.sourceType!]} · {tip.entryReference}<br/>{tip.sourceLocator}</small></div>}
    {row.eligible && <details>
      <summary>{tip?.state === "DOCUMENTED" ? "Replace source review" : "Record source review"}</summary>
      <form className={styles.form} onSubmit={e => {
        e.preventDefault(); const form = e.currentTarget, fields = new FormData(form);
        void save({ state: "DOCUMENTED", sourceType: fields.get("sourceType"), sourceLocator: fields.get("sourceLocator"), entryReference: fields.get("entryReference"), sourceDate: fields.get("sourceDate"), sourceAmount: fields.get("sourceAmount"), documentId: fields.get("documentId"), note: fields.get("note"), confirmed: fields.get("confirmed") === "on" }).then(ok => { if (ok) form.reset(); });
      }}>
        <label className={styles.wide}>Source type<select name="sourceType" required>{SOURCE_EVIDENCE_TYPES.map(type => <option key={type} value={type}>{SOURCE_EVIDENCE_LABELS[type]}</option>)}</select></label>
        <label>Original record location<input name="sourceLocator" required minLength={3} maxLength={180} placeholder="File, receipt register or report" /></label>
        <label>Unique transaction / row reference<input name="entryReference" required maxLength={150} /></label>
        <label>Source transaction date<input name="sourceDate" type="date" required /></label>
        <label>Source amount ($)<input name="sourceAmount" inputMode="decimal" pattern="-?[0-9]+(\.[0-9]{1,2})?" title="Enter an amount such as 125.00 or -125.00" required /></label>
        <label className={styles.wide}>Private source file on account (optional)<select name="documentId" value={documentId} onChange={e => setDocumentId(e.target.value)}><option value="">No file linked</option>{[...row.documents, ...uploaded.filter(d => !row.documents.some(old => old.id === d.id))].map(d => <option value={d.id} key={d.id}>{d.fileName}</option>)}</select></label>
        <details className={styles.wide}><summary>Upload a source file</summary><label>PDF, JPEG or PNG<input type="file" accept=".pdf,image/jpeg,image/png" onChange={e => setFile(e.target.files?.[0] ?? null)} /></label><button type="button" disabled={!file || uploading || busy} onClick={() => void attach()}>{uploading ? "Uploading…" : "Attach to account"}</button>{uploadError && <p className={styles.error} role="alert">{uploadError}</p>}{uploaded.length > 0 && <p className={styles.muted} role="status">Source file attached to account; save the source review to link it to this entry.</p>}</details>
        <label className={styles.wide}>Findings<textarea name="note" rows={2} minLength={5} maxLength={1000} required placeholder="How the date, amount and entry type were corroborated" /></label>
        <label className={styles.wide}><input type="checkbox" name="confirmed" required /> I checked the actual source and matched this exact transaction type, date and amount. This is not a posting or waiver.</label>
        <button className={styles.primary} disabled={busy || uploading}>Save source review</button>
      </form>
    </details>}
    {row.eligible && tip?.state === "DOCUMENTED" && <details><summary>Withdraw incorrect evidence</summary><form className={styles.form} onSubmit={e => {
      e.preventDefault(); const form = e.currentTarget, fields = new FormData(form);
      void save({ state: "WITHDRAWN", note: fields.get("note"), confirmed: fields.get("confirmed") === "on" }).then(ok => { if (ok) form.reset(); });
    }}><label className={styles.wide}>Reason<textarea name="note" minLength={5} maxLength={1000} required rows={2}/></label><label className={styles.wide}><input type="checkbox" name="confirmed" required/> Withdraw this source review and invalidate readiness evidence that depended on it.</label><button disabled={busy}>Withdraw evidence</button></form></details>}
    {row.history.length > 0 && <details><summary>Source review history ({row.history.length})</summary>{row.history.map(h => <article key={h.id} className={styles.card}>
      <strong>{h.state === "DOCUMENTED" ? "Source recorded" : "Source withdrawn"}</strong> · {h.reviewerName}, {formatWhen(h.recordedAt)}<br/>
      {h.sourceType && <small>{SOURCE_EVIDENCE_LABELS[h.sourceType]} · {h.sourceLocator} / {h.entryReference}<br/>{formatDay(h.sourceDate)} · {formatCents(h.sourceAmountCents)}<br/></small>}{h.note}
      {h.document && <div><Link href={`/api/collections/accounts/${row.account.id}/documents/${h.document.id}`}>{h.document.fileName}</Link><br/><small>Recorded SHA-256: {h.document.checksum}</small></div>}
      <small>Evidence ID: {h.id}</small>
    </article>)}</details>}
  </>;
}
