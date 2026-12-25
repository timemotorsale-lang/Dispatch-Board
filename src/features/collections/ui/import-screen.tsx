"use client";
import Link from "next/link";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { chicagoToday, formatCents } from "../domain/money-dates";
import { BUCKET_LABELS, BUCKETS, type Bucket } from "../domain/status";
import styles from "./collections.module.css";
import { SupplementalImportPanel } from "./supplemental-import-panel";
import { formatDay } from "../domain/account-ref";
import { DESTINATION_LABEL, type ImportRecovery } from "@/server/migration/receipt-domain";

type Summary = { totalRows: number; created: number; updated: number; unchanged: number; needsReview: number; errors: number; missing: number; totalBalanceCents: number; bucketCounts: Record<Bucket, number> };
type Issue = { rowNumber: number | null; message: string };
type PreviewRow = { rowNumber: number; externalAccountId: string; buyerName: string; dealNumber: string | null; stockNumber: string | null; daysPastDue: number; amountDueCents: number; totalBalanceCents: number; bucket: Bucket; change: "NEW" | "UPDATED" | "UNCHANGED"; needsReview: boolean; identityConflict?: boolean; reviewReasons: string[]; changedFields?: string[] };
type Preview = { id: string; fileStored: boolean; status: string; fileName: string; asOfDate: string; summary: Summary | null; errors: Issue[]; blockedIdentityRows?: number; unknownColumns: string[]; rows: PreviewRow[]; missing: Array<{ id: string; externalAccountId: string; buyerNameRaw: string; dealNumber: string | null }> };
export type ImportRunSummary = { id: string; fileName: string; status: string; asOfDate: string | null; createdAt: string; totalRows: number; createdCount: number; updatedCount: number; needsReviewCount: number; errorCount: number; missingCount: number; totalBalanceCents: number; fileStored: boolean; recovery?: ImportRecovery | null };

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Something went wrong. Nothing was changed.");
  return body as T;
}

const FILTERS = [
  { key: "ALL", label: "All rows" },
  { key: "NEW", label: "New" },
  { key: "UPDATED", label: "Updated" },
  { key: "UNCHANGED", label: "Unchanged" },
  { key: "REVIEW", label: "Needs review" },
  { key: "BLOCKED", label: "Blocked identity" }
] as const;

export function ImportScreen({ initialRuns, initialReceipt = null, initialSupplementary = null, initialError = "" }: { initialRuns: ImportRunSummary[]; initialReceipt?: string | null; initialSupplementary?: string | null; initialError?: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [asOfDate, setAsOfDate] = useState("");
  const [busy, setBusy] = useState(Boolean(initialReceipt));
  const [error, setError] = useState(initialError);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [supplementalRunId, setSupplementalRunId] = useState<string | null>(initialSupplementary);
  const [supplementalBusy, setSupplementalBusy] = useState(Boolean(initialSupplementary));
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("ALL");
  const [issuePage, setIssuePage] = useState(1);
  const [runs, setRuns] = useState<ImportRunSummary[]>(initialRuns);
  const [historyStale, setHistoryStale] = useState(false);
  const [openedLinkedReceipt, setOpenedLinkedReceipt] = useState(false);

  useEffect(() => {
    if (!initialReceipt) return;
    const abort = new AbortController();
    void fetch(`/api/collections/import/${encodeURIComponent(initialReceipt)}`, { cache: "no-store", signal: abort.signal })
      .then(readJson<Preview>)
      .then(result => { if (!abort.signal.aborted) { setPreview(result); setOpenedLinkedReceipt(true); } })
      .catch(() => { if (!abort.signal.aborted) setError("This financial receipt is unavailable. Check the import history or ask a manager."); })
      .finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [initialReceipt]);
  useEffect(() => {
    if (openedLinkedReceipt) document.getElementById("financial-receipt")?.scrollIntoView({ block: "start" });
  }, [openedLinkedReceipt]);

  const loadRuns = useCallback(async () => {
    try { setRuns((await readJson<{ imports: ImportRunSummary[] }>(await fetch("/api/collections/import", { cache: "no-store" }))).imports); setHistoryStale(false); }
    catch { setHistoryStale(true); }
  }, []);

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (busy || supplementalBusy) return;
    if (!file) { setError("Choose the account file first."); return; }
    setBusy(true); setError(""); setNotice(""); setPreview(null); setSupplementalRunId(null); setFilter("ALL"); setIssuePage(1);
    try {
      const form = new FormData();
      form.set("file", file);
      if (asOfDate) form.set("asOfDate", asOfDate);
      const result = await readJson<{ runId: string; kind: "FINANCIAL" | "SUPPLEMENTARY" | "CRM_CUSTOMERS" }>(await fetch("/api/collections/import", { method: "POST", body: form }));
      if (result.kind === "CRM_CUSTOMERS") {
        setNotice("All Customers is a CRM customer directory, not a Collections financial report. Open Customer Directory Import below and select the same file. No Collections records were changed.");
      } else if (result.kind === "SUPPLEMENTARY") {
        setSupplementalBusy(true);
        setSupplementalRunId(result.runId);
      } else {
        setPreview(await readJson<Preview>(await fetch(`/api/collections/import/${result.runId}`, { cache: "no-store" })));
      }
      await loadRuns();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function openPreview(runId: string) {
    if (busy || supplementalBusy) return;
    setBusy(true); setError(""); setNotice(""); setSupplementalRunId(null); setFilter("ALL"); setIssuePage(1);
    try { setPreview(await readJson<Preview>(await fetch(`/api/collections/import/${runId}`, { cache: "no-store" }))); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function commit() {
    if (!preview || preview.errors.length || preview.blockedIdentityRows || preview.status !== "PREVIEW") return;
    setBusy(true); setError("");
    try {
      const result = await readJson<{ created: number; updated: number; unchanged: number; needsReview: number; missing: number; dmsPromisesCreated: number }>(await fetch(`/api/collections/import/${preview.id}/commit`, { method: "POST" }));
      setNotice(`Import saved. ${result.created} new, ${result.updated} updated, ${result.unchanged} unchanged. ${result.needsReview} need review, ${result.missing} not in this file, ${result.dmsPromisesCreated} promise date(s) from the source system added.`);
      setPreview(null); setFile(null);
      await loadRuns();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function cancel() {
    if (!preview) return;
    setBusy(true); setError("");
    try {
      await readJson(await fetch(`/api/collections/import/${preview.id}/cancel`, { method: "POST" }));
      setNotice("Import cancelled. Nothing was changed.");
      setPreview(null);
      await loadRuns();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const rows = useMemo(() => (preview?.rows ?? []).filter(row =>
    filter === "ALL" ? true : filter === "REVIEW" ? row.needsReview : filter === "BLOCKED" ? row.identityConflict : row.change === filter), [preview, filter]);

  return (
    <>
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
      {notice ? <p className={styles.notice} role="status">{notice}</p> : null}

      <section className={styles.panel} aria-labelledby="upload-heading">
        <h2 id="upload-heading">1. Upload a source report</h2>
        <p className={styles.muted}>Upload either <strong>Active Accounts</strong> or <strong>Active Accounts with Customer Information</strong> in Excel or CSV. Collections identifies the report from its columns and opens the correct preview. Supplementary reports never change balances or aging.</p>
        <p>Customer directories belong in <Link href="/crm-next/customers/import">CRM Customer Directory Import</Link> (DealerCenter All Customers, or customer-only CSV/Excel). For other reports, open the <Link href="/administration/data-migration">Data Migration Center</Link>.</p>
        <form className={styles.form} onSubmit={upload}>
          <label>
            Source report file
            <input type="file" accept=".xlsx,.csv" onChange={event => setFile(event.target.files?.[0] ?? null)} />
          </label>
          <label>
            Data as of (required if not dated in file name)
            <input type="date" max={chicagoToday()} value={asOfDate} onChange={event => setAsOfDate(event.target.value)} />
            <small>Use the actual report date. Leave empty only if the file name contains that date.</small>
          </label>
          <div className={`${styles.actions} ${styles.wide}`}>
            <button className={styles.primary} type="submit" disabled={busy || supplementalBusy || !file}>{busy ? "Working…" : "Upload and preview"}</button>
          </div>
        </form>
      </section>

      {preview ? (
        <section className={styles.panel} aria-labelledby="preview-heading" id="financial-receipt" style={{ scrollMarginTop: 100 }}>
          <h2 id="preview-heading">{preview.status === "PREVIEW" ? "2. Check the preview" : "Import receipt"}: {preview.fileName}</h2>
          <p className={styles.muted}>{preview.status === "FAILED" ? "This report cannot update Collections." : preview.status === "COMMITTED" ? <>Committed report. Data as of {formatDay(preview.asOfDate)}. No changes are made by reopening this receipt.</> : preview.status === "CANCELLED" ? "Cancelled. No account records were changed." : <>Data as of {formatDay(preview.asOfDate)}. Compare the account count and total balance with the source report before confirming.</>}</p>
          {preview.errors.length ? (
            <div className={styles.warning} role="alert">
              <strong>Import blocked: {preview.errors.length} issue(s).</strong>{" "}
              No accounts were changed. Correct these rows in the source system, export the complete report again, and upload it for a new preview. Invalid rows and duplicate account IDs cannot update balances or mark accounts missing. Only use a complete, unfiltered Active Accounts export.
              <ul>{preview.errors.slice((issuePage - 1) * 20, issuePage * 20).map((issue, i) => <li key={i}>{issue.message}</li>)}</ul>
              {preview.errors.length > 20 ? <div className={styles.actions}>
                <button type="button" disabled={issuePage === 1} onClick={() => setIssuePage(p => p - 1)}>Previous issues</button>
                <span>Page {issuePage} of {Math.ceil(preview.errors.length / 20)}</span>
                <button type="button" disabled={issuePage * 20 >= preview.errors.length} onClick={() => setIssuePage(p => p + 1)}>Next issues</button>
              </div> : null}
            </div>
          ) : null}
          {preview.status !== "FAILED" && !preview.fileStored ? <p className={styles.warning}>The original was not saved in private storage. Keep the source export securely for audit; ask the administrator to check document storage.</p> : null}
          {preview.fileStored ? <p><a href={`/api/collections/import/${preview.id}/original`}>Download original report</a></p> : null}
          {preview.status !== "FAILED" && preview.unknownColumns.length ? <p className={styles.muted}>Extra columns ignored: {preview.unknownColumns.join(", ")}.</p> : null}
          {preview.status === "PREVIEW" && preview.errors.length ? <button type="button" disabled={busy} onClick={cancel}>Cancel blocked preview</button> : null}
          {preview.summary && !preview.errors.length ? (
            <>
              {Boolean(preview.blockedIdentityRows) && (
                <div className={styles.warning} role="alert">
                  <strong>Financial confirmation blocked: {preview.blockedIdentityRows} linked account identity conflict(s).</strong> No accounts were changed. Verify the reported buyer, vehicle and deal against the confirmed account, resolve the discrepancy at the source, and upload a fresh complete report.
                  <div className={styles.actions}><button type="button" onClick={() => setFilter("BLOCKED")}>Show blocked rows</button></div>
                </div>
              )}
              <div className={styles.tiles}>
                <div className={styles.tile}>Accounts<strong>{preview.summary.totalRows}</strong></div>
                <div className={styles.tile}>Total balance<strong>{formatCents(preview.summary.totalBalanceCents)}</strong></div>
                <div className={styles.tile}>New<strong>{preview.summary.created}</strong></div>
                <div className={styles.tile}>Updated<strong>{preview.summary.updated}</strong></div>
                <div className={styles.tile}>Unchanged<strong>{preview.summary.unchanged}</strong></div>
                <div className={styles.tile}>Needs review<strong>{preview.summary.needsReview}</strong></div>
                <div className={styles.tile}>Not in this file<strong>{preview.summary.missing}</strong></div>
              </div>
              <h3>Accounts by days past due</h3>
              <div className={styles.tiles}>
                {BUCKETS.map(bucket => <div key={bucket} className={styles.tile}>{BUCKET_LABELS[bucket]}<strong>{preview.summary!.bucketCounts[bucket]}</strong></div>)}
              </div>
              {preview.missing.length ? (
                <div className={styles.warning}>
                  <strong>{preview.missing.length} account(s) are not in this file.</strong> They may be paid off, closed or repossessed in the source system. They won&apos;t be deleted; after you confirm, they&apos;ll be listed under &quot;Not in latest import&quot; so you can confirm what happened.
                  <ul>{preview.missing.slice(0, 15).map(item => <li key={item.id}>{item.buyerNameRaw}{item.dealNumber ? ` · Deal #${item.dealNumber}` : ""}</li>)}</ul>
                </div>
              ) : null}
              <div className={styles.actions} role="group" aria-label="Filter preview rows">
                {FILTERS.map(item => <button key={item.key} type="button" aria-pressed={filter === item.key} className={filter === item.key ? styles.primary : undefined} onClick={() => setFilter(item.key)}>{item.label}</button>)}
              </div>
              <div className={styles.tableWrap}>
                <table className={`${styles.table} ${styles.importReviewTable}`}>
                  <caption className={styles.srOnly}>Preview rows</caption>
                  <thead><tr><th>Row</th><th>Customer</th><th>Deal #</th><th className={styles.hideOnPhone}>Stock #</th><th className={styles.num}>Days late</th><th className={styles.num}>Amount due</th><th className={styles.num}>Balance</th><th>Change</th><th>Review</th></tr></thead>
                  <tbody>
                    {rows.slice(0, 500).map(row => (
                      <tr key={row.externalAccountId}>
                        <td>{row.rowNumber}</td>
                        <td>{row.buyerName}</td>
                        <td>{row.dealNumber ?? "—"}</td>
                        <td className={styles.hideOnPhone}>{row.stockNumber ?? "—"}</td>
                        <td className={styles.num}>{row.daysPastDue}</td>
                        <td className={styles.num}>{formatCents(row.amountDueCents)}</td>
                        <td className={styles.num}>{formatCents(row.totalBalanceCents)}</td>
                        <td><span className={styles.badge}>{row.change.toLowerCase()}</span></td>
                        <td>{row.needsReview ? <details><summary><span className={`${styles.badge} ${row.identityConflict ? styles.badgeBad : styles.badgeWarn}`}>{row.identityConflict ? "Blocked · identity conflict" : "Needs review"}</span></summary>
                          <ul>{row.reviewReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
                          {row.changedFields?.length ? <small>Changed source fields: {row.changedFields.join(", ")}</small> : null}
                        </details> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length === 0 ? <p className={styles.empty}>No rows in this view.</p> : null}
              </div>
              <div className={styles.actions}>
                <button type="button" className={styles.primary} disabled={busy || preview.status !== "PREVIEW" || preview.errors.length > 0 || Boolean(preview.blockedIdentityRows)} onClick={commit}>{busy ? "Saving…" : "Confirm import"}</button>
                <button type="button" disabled={busy || preview.status !== "PREVIEW"} onClick={cancel}>Cancel</button>
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      <SupplementalImportPanel key={supplementalRunId ?? "history"} requestedRunId={supplementalRunId} onOpen={id => { setPreview(null); setSupplementalBusy(true); setSupplementalRunId(id); }} uploadBusy={busy} busy={supplementalBusy} setBusy={setSupplementalBusy} onSaved={loadRuns} />
      <section className={styles.panel} aria-labelledby="history-heading">
        <h2 id="history-heading">Recent financial imports</h2>
        <p className={styles.muted}>Previous attempts remain unchanged for audit. A recovery badge means this exact file was successfully imported; financial values below refer only to the original financial attempt.</p>
        {historyStale ? <p role="alert" className={styles.error}>Import receipt history could not refresh. Showing the last retrieved history. <button type="button" onClick={() => void loadRuns()}>Retry history</button></p> : null}
        {runs.length === 0 ? <p className={styles.empty}>No imports yet. Upload your first account file above.</p> : (
          <div className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.importReviewTable}`}>
              <caption className={styles.srOnly}>Recent imports</caption>
              <thead><tr><th>Data as of</th><th>File</th><th>Status</th><th className={styles.num}>Rows</th><th className={styles.num}>Balance</th><th className={styles.num}>Needs review</th><th className={styles.num}>Not in file</th></tr></thead>
              <tbody>
                {runs.map(run => (
                  <tr key={run.id}>
                    <td>{run.status === "FAILED" ? "Not applied" : formatDay(run.asOfDate)}</td>
                    <td>{run.fileName}
                      <div className={styles.actions}>
                        {run.status === "FAILED" || run.status === "PREVIEW" ? <button type="button" disabled={busy || supplementalBusy} onClick={() => void openPreview(run.id)}>{run.status === "FAILED" ? "View issues" : "Resume preview"}</button> : null}
                        {run.recovery?.destination === "CRM" ? <Link href={`/crm-next/customers/import?receipt=${encodeURIComponent(run.recovery.receiptId)}#receipt-${run.recovery.receiptId}`}>Open CRM receipt</Link> : null}
                        {run.recovery?.destination === "SUPPLEMENTARY" ? <button type="button" disabled={busy || supplementalBusy} onClick={() => { setPreview(null); setSupplementalBusy(true); setSupplementalRunId(run.recovery!.receiptId); }}>Open saved supplementary report</button> : null}
                        {run.recovery?.destination === "FINANCIAL" ? <button type="button" disabled={busy || supplementalBusy} onClick={() => void openPreview(run.recovery!.receiptId)}>Open saved financial report</button> : null}
                        {!run.recovery && run.status === "FAILED" && /\ball[\s_-]+customers\b/i.test(run.fileName) ? <Link href="/crm-next/customers/import">Import in CRM</Link> : null}
                        {!run.recovery && run.status === "FAILED" && /active accounts with customer information/i.test(run.fileName) ? <a href="#supplementary-import">Check supplementary archive</a> : null}
                        {run.fileStored ? <a href={`/api/collections/import/${run.id}/original`}>Original report</a> : run.status === "COMMITTED" ? <small>Original not saved</small> : null}
                      </div>
                    </td>
                    <td>{run.recovery ? <><span className={`${styles.badge} ${styles.badgeGood}`}>{run.recovery.relationship === "LATER_IMPORT" ? "Recovered" : "Already imported"} · {DESTINATION_LABEL[run.recovery.destination]}</span><div><small>Original attempt: failed</small></div><div><small>{run.recovery.counts.total ?? "—"} records · {run.recovery.counts.created !== null ? `${run.recovery.counts.created} created` : run.recovery.counts.matched !== null ? `${run.recovery.counts.matched} matched` : "saved"}</small></div></> : <span className={`${styles.badge} ${run.status === "COMMITTED" ? styles.badgeGood : run.status === "FAILED" ? styles.badgeBad : ""}`}>{run.status.toLowerCase()}</span>}</td>
                    <td className={styles.num}>{run.totalRows}</td>
                    <td className={styles.num}>{run.status === "FAILED" ? "—" : formatCents(run.totalBalanceCents)}</td>
                    <td className={styles.num}>{run.status === "FAILED" ? "—" : run.needsReviewCount}</td>
                    <td className={styles.num}>{run.status === "FAILED" ? "—" : run.missingCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
