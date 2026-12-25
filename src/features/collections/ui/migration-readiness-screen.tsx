"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { MIGRATION_KINDS, type MigrationKind } from "../domain/migration-readiness";
import { HISTORY_PROFILES } from "../import/history-profiles";
import type { getMigrationReadiness, previewMigrationReview } from "../server/migration-readiness";
import { formatWhen } from "./client-api";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getMigrationReadiness>>;
type Preview = Awaited<ReturnType<typeof previewMigrationReview>>;
type Summary = Preview["summary"];
const labels: Record<MigrationKind, string> = { CONTRACTS: "Contracts", PAYMENTS: "Payment history", NOTES: "Note inventory" };
const statusLabels = { MISSING: "No review", WITHDRAWN: "Withdrawn", STALE: "Evidence changed", CURRENT_MATCHED: "Source rows matched", CURRENT_EXCEPTIONS: "Exceptions remain", CURRENT_INVENTORY: "Inventory reviewed only" } as const;
const PAGE = 50;

function Comparison({ summary }: { summary: Summary }) {
  const [tab, setTab] = useState<"accounts" | "source">("accounts");
  const [onlyExceptions, setOnlyExceptions] = useState(true);
  const [page, setPage] = useState(1);
  const accounts = summary.accounts.filter(row => !onlyExceptions || row.issues.length > 0);
  const rows = summary.sourceChecks.filter(row => !onlyExceptions || row.result === "EXCEPTION");
  const total = tab === "accounts" ? accounts.length : rows.length;
  const pages = Math.max(1, Math.ceil(total / PAGE)), current = Math.min(page, pages);
  const offset = (current - 1) * PAGE;
  return <>
    <div className={styles.tiles}>
      <div className={styles.tile}><span>Declared and parsed</span><strong>{summary.declaredRows}</strong></div>
      <div className={styles.tile}><span>{summary.kind === "NOTES" ? "Inventoried rows" : "Exact matches"}</span><strong>{summary.kind === "NOTES" ? summary.inventoried : summary.matched}</strong></div>
      <div className={styles.tile}><span>Source exceptions</span><strong>{summary.exceptions}</strong></div>
      <div className={styles.tile}><span>Active accounts with exceptions</span><strong>{summary.activeExceptions}</strong></div>
    </div>
    <div className={styles.actions}>
      <button type="button" aria-pressed={tab === "accounts"} className={tab === "accounts" ? styles.primary : undefined} onClick={() => { setTab("accounts"); setPage(1); }}>Account coverage</button>
      <button type="button" aria-pressed={tab === "source"} className={tab === "source" ? styles.primary : undefined} onClick={() => { setTab("source"); setPage(1); }}>Source rows</button>
      <label className={styles.check}><input type="checkbox" checked={onlyExceptions} onChange={e => { setOnlyExceptions(e.target.checked); setPage(1); }} /> Exceptions only</label>
    </div>
    <div className={styles.tableWrap}>
      {tab === "accounts" ? <table className={styles.table}><thead><tr><th>Account</th><th>Scope</th><th>Source rows</th><th>{summary.kind === "NOTES" ? "Inventoried" : "Matched"}</th>{summary.kind === "PAYMENTS" ? <th>Uncovered ledger / total</th> : null}<th>Review</th></tr></thead><tbody>
        {accounts.slice(offset, offset + PAGE).map(row => <tr key={row.accountId}><td><Link href={`/collections/accounts/${encodeURIComponent(row.accountId)}`}>{row.externalId}</Link></td><td>{row.active ? "Active" : "Historical"}</td><td>{row.sourceRows}</td><td>{row.matchedRows}</td>{summary.kind === "PAYMENTS" ? <td>{row.uncoveredLedgerRows} / {row.ledgerRows}</td> : null}<td>{row.issues.join(" ") || "No row exceptions"}</td></tr>)}
      </tbody></table> : <table className={styles.table}><thead><tr><th>Source row</th><th>Account</th><th>Result</th><th>Review</th></tr></thead><tbody>
        {rows.slice(offset, offset + PAGE).map(row => <tr key={row.line}><td>{row.line}</td><td>{row.account}</td><td>{row.result === "EXCEPTION" ? "Exception" : row.result === "INVENTORIED" ? "Inventoried" : "Exact match"}</td><td>{row.issues.join(" ") || "No row exceptions"}</td></tr>)}
      </tbody></table>}
      {!total ? <p>No {onlyExceptions ? "exceptions" : "records"} in this view.</p> : null}
    </div>
    <div className={styles.actions}><button type="button" disabled={current <= 1} onClick={() => setPage(current - 1)}>Previous</button><span>{total} records · Page {current} of {pages}</span><button type="button" disabled={current >= pages} onClick={() => setPage(current + 1)}>Next</button></div>
  </>;
}

export function MigrationReadinessScreen({ data }: { data: Data }) {
  const router = useRouter();
  const [kind, setKind] = useState<MigrationKind>("CONTRACTS");
  const [through, setThrough] = useState(data.today);
  const [locator, setLocator] = useState("");
  const [count, setCount] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mappingVersionId, setMappingVersionId] = useState(data.activeMappings.find(m => m.kind === "CONTRACTS")?.id ?? "");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const review = data.reviews.find(r => r.kind === kind)!;
  const activeMapping = data.activeMappings.find(m => m.kind === kind);
  const fields = kind === "NOTES" ? ["externalAccountId", "date", "reference"] : HISTORY_PROFILES[kind].fields.map(f => f.field);
  function invalidate() { setPreview(null); setConfirmed(false); setFeedback(""); setError(""); }
  function switchKind(next: MigrationKind) {
    setKind(next); setFile(null); setCount(""); setLocator(""); setMapping({}); setMappingVersionId(data.activeMappings.find(m => m.kind === next)?.id ?? ""); setReason(""); invalidate();
  }
  async function submit(action: "PREVIEW" | "RECORD" | "WITHDRAW", event?: FormEvent) {
    event?.preventDefault();
    if (busy || (action !== "WITHDRAW" && !file)) return;
    const form = new FormData();
    form.set("action", action); form.set("kind", kind);
    if (action === "WITHDRAW") {
      form.set("previousId", review.reviewId ?? ""); form.set("reason", reason);
    } else {
      form.set("file", file!); form.set("through", through); form.set("sourceLocator", locator); form.set("declaredRows", count);
      form.set("columnMap", JSON.stringify(mappingVersionId ? {} : Object.fromEntries(Object.entries(mapping).filter(([, value]) => value.trim()))));
      if (mappingVersionId) form.set("mappingVersionId", mappingVersionId);
      if (action === "RECORD" && preview) {
        form.set("previousId", preview.previousId ?? ""); form.set("token", preview.token); form.set("confirmed", confirmed ? "yes" : "no");
      }
    }
    setBusy(true); setError(""); setFeedback("");
    if (action === "PREVIEW") { setPreview(null); setConfirmed(false); }
    try {
      const response = await fetch("/api/collections/migration-readiness", { method: "POST", body: form, cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The migration review could not be processed.");
      if (action === "PREVIEW") setPreview(result as Preview);
      else { setFeedback(result.message); setPreview(null); setConfirmed(false); setReason(""); router.refresh(); }
    } catch (err) { setError(err instanceof Error ? err.message : "The migration review could not be processed."); }
    finally { setBusy(false); }
  }
  return <>
    <div className={styles.actions}><Link className={styles.button} href="/collections/reconciliation">Reconciliation and history import</Link><Link className={styles.button} href="/collections/cutover-readiness">Parallel-run readiness</Link><Link className={styles.button} href="/administration/data-migration/mappings">Manage mapping versions</Link></div>
    <div className={styles.warning}>The existing financial system remains authoritative. These reviews do not import records, certify balances, waive differences, or authorize cutover. Keep the complete original files in your approved private archive; the review stores the checksum and row comparisons, not the file or note contents.</div>
    <nav className={styles.tabbar} aria-label="Migration evidence sheets">
      {MIGRATION_KINDS.map(k => <button key={k} type="button" disabled={busy} aria-pressed={kind === k} aria-current={kind === k ? "page" : undefined} onClick={() => switchKind(k)}>{labels[k]} · {statusLabels[data.reviews.find(r => r.kind === k)!.status]}</button>)}
    </nav>
    <section className={styles.panel}>
      <h2>1. Source file</h2>
      <p>{kind === "NOTES" ? "Inventory an export with account ID, note date, and stable note reference. Note text is not migrated or reviewed here." : kind === "PAYMENTS" ? "Use a complete transaction-history export with account ID, actual type, date, amount and unique source reference. No opening balance or inferred entry counts as full transaction history." : "Use a full contracts export with explicit calculation method, dates, terms and amounts. Compare with stored contract terms and initial/current schedule structure."}</p>
      <form onSubmit={e => void submit("PREVIEW", e)}>
        <fieldset disabled={busy} className={styles.form}>
          <label>source export<input key={kind} type="file" accept=".csv,.xlsx" required onChange={e => { setFile(e.target.files?.[0] ?? null); invalidate(); }} /></label>
          <label>Report cutoff<input type="date" max={data.today} required value={through} onChange={e => { setThrough(e.target.value); invalidate(); }} /></label>
          <label>Record count from original report<input type="number" min={0} max={20000} step={1} required value={count} onChange={e => { setCount(e.target.value); invalidate(); }} /></label>
          <label>Private archive / report reference<input value={locator} minLength={5} maxLength={180} required onChange={e => { setLocator(e.target.value); invalidate(); }} placeholder="Archive ID or approved report reference" /></label>
          <label>Column mapping<select value={mappingVersionId} onChange={e => { setMappingVersionId(e.target.value); invalidate(); }}>
            <option value="">One-time / standard headers</option>
            {activeMapping && <option value={activeMapping.id}>Saved company mapping · v{activeMapping.version}</option>}
            {mappingVersionId && activeMapping?.id !== mappingVersionId && <option value={mappingVersionId} disabled>Mapping changed · select current version</option>}
          </select></label>
          <details className={styles.wide}><summary>{mappingVersionId ? "View saved mapping" : "Column mapping (if export headers differ)"}</summary><div className={styles.form}>{fields.map(f => <label key={f}>{f.replace(/([A-Z])/g, " $1")}<input value={mappingVersionId ? (activeMapping?.id === mappingVersionId ? activeMapping.columnMap[f] ?? "" : "") : mapping[f] ?? ""} readOnly={Boolean(mappingVersionId)} maxLength={150} placeholder="Auto-detect header" onChange={e => { setMapping(m => ({ ...m, [f]: e.target.value })); invalidate(); }} /></label>)}</div></details>
          <div className={styles.actions}><button type="submit" className={styles.primary}>{busy ? "Checking..." : "Compare source records"}</button></div>
        </fieldset>
      </form>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      {feedback ? <p className={styles.notice} role="status">{feedback}</p> : null}
    </section>
    {preview ? <section className={styles.panel}>
      <h2>2. Preview — {preview.summary.fileName}</h2>
      {preview.summary.mappingVersion && <p>Company mapping version {preview.summary.mappingVersion.version}</p>}
      <p className={styles.muted}>Source SHA-256: {preview.summary.sourceHash}</p>
      <Comparison key={preview.token} summary={preview.summary} />
      <label className={styles.check}><input type="checkbox" disabled={busy} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> I reviewed the original source, declared count and exceptions; this record does not change financial readiness by itself.</label>
      <button className={styles.primary} type="button" disabled={busy || !confirmed} onClick={() => void submit("RECORD")}>Save review evidence</button>
    </section> : null}
    <section className={styles.panel}>
      <h2>Current saved review</h2>
      <p><span className={review.status === "CURRENT_MATCHED" ? styles.chipGood : styles.chipWarn}>{statusLabels[review.status]}</span> {review.recordedAt ? `${formatWhen(review.recordedAt)} · ${review.reviewer ?? ""}` : ""}</p>
      {review.summary ? <>
        <p>{review.summary.fileName} · Through {review.summary.through} · Archive {review.summary.sourceLocator}</p>
        {review.summary.mappingVersion && <p>Company mapping version {review.summary.mappingVersion.version} · saved with this review</p>}
        <p className={styles.muted}>Source SHA-256: {review.summary.sourceHash}</p>
        {review.status === "STALE" ? <p className={styles.warning}>Underlying account/contract/ledger evidence changed. Saved results below are historical; preview the original or updated export again.</p> : <p className={styles.muted}>This review establishes only the compared file through its cutoff, not later transactions or completeness of the source export itself.</p>}
        <Comparison key={review.reviewId} summary={review.summary} />
        <form onSubmit={e => void submit("WITHDRAW", e)}>
          <label>Withdrawal reason<input value={reason} onChange={e => setReason(e.target.value)} required minLength={5} maxLength={1000} disabled={busy} /></label>
          <button type="submit" disabled={busy || reason.trim().length < 5}>Withdraw current review</button>
        </form>
      </> : review.reason ? <p>{review.reason}</p> : <p>No saved evidence yet.</p>}
    </section>
  </>;
}
