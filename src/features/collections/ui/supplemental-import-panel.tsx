"use client";
import { useEffect, useState } from "react";
import type { SupplementalRow } from "../import/supplemental";
import styles from "./collections.module.css";

type Summary = { total: number; matched: number; historical: number; review: number };
type Run = { id: string; fileName: string; status: string; asOfDate: string; summary: Summary };
type PreviewRow = Omit<SupplementalRow, "values"> & { approvalStatus: string; previouslyApproved: boolean; values: Pick<SupplementalRow["values"], "Deal Identifier" | "Signer First Name" | "Signer Last Name" | "Vehicle Stock Number" | "Account Status"> };
type Preview = Run & { page: number; pages: number; rows: PreviewRow[]; approval: { current: boolean; ready: number[]; approvedCount: number; fingerprint: string } };
const endpoint = "/api/collections/supplemental-import";
async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Could not complete the supplementary import.");
  return body;
}
export function SupplementalImportPanel({ requestedRunId, onOpen, uploadBusy, busy, setBusy, onSaved }: { requestedRunId: string | null; onOpen: (id: string) => void; uploadBusy: boolean; busy: boolean; setBusy: (busy: boolean) => void; onSaved?: () => Promise<void> }) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sourceRow, setSourceRow] = useState<{ sourceRow: SupplementalRow; matchApproved: boolean; previouslyApproved: boolean } | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [filter, setFilter] = useState("ALL");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const refresh = async () => setRuns(await request<Run[]>(endpoint));
  useEffect(() => {
    let active = true;
    void request<Run[]>(endpoint).then(result => { if (active) setRuns(result); }).catch(e => { if (active) setError(e.message); });
    if (requestedRunId) {
      document.getElementById("supplementary-import")?.scrollIntoView({ block: "start" });
      void request<Preview>(endpoint + "?" + new URLSearchParams({ id: requestedRunId, filter: "ALL", page: "1" }))
        .then(result => { if (active) { setPreview(result); setSelected([]); if (result.status === "COMMITTED") setMessage("This supplementary report is already saved. No duplicate import or financial changes were made."); } })
        .catch(e => { if (active) setError(e.message); })
        .finally(() => { if (active) setBusy(false); });
    }
    return () => { active = false; };
  }, [requestedRunId, setBusy]);
  async function perform(fn: () => Promise<void>) {
    setBusy(true); setError(""); setMessage("");
    try { await fn(); } catch(e) { setError(e instanceof Error ? e.message : "Unable to complete this action."); }
    finally { setBusy(false); }
  }
  const read = async (id: string, selected = "ALL", page = 1) => {
    const result = await request<Preview>(endpoint + "?" + new URLSearchParams({ id, filter: selected, page: String(page) }));
    if (preview?.id !== result.id || preview.approval.fingerprint !== result.approval.fingerprint) setSelected([]);
    else setSelected(old => old.filter(n => result.approval.ready.includes(n)));
    setConfirming(false);
    setSourceRow(null); setFilter(selected); setPreview(result);
  };
  const approve = () => {
    if (!preview || !selected.length || !confirming || busy || uploadBusy) return;
    void perform(async () => {
      const result = await request<{ approved: number; alreadyApproved: number }>(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: preview.id, action: "approveMatches", rowNumbers: selected, fingerprint: preview.approval.fingerprint, confirmed: true }) });
      setSelected([]); setConfirming(false);
      setMessage(`${result.approved} matches approved${result.alreadyApproved ? `; ${result.alreadyApproved} already approved` : ""}. No financial or contact records changed.`);
      try { await read(preview.id, filter, preview.page); }
      catch { setPreview(null); setError("Approval saved, but the report could not refresh. Reopen the saved report to see updated statuses."); }
    });
  };
  const finish = (action: "commit" | "cancel") => {
    if (!preview) return;
    void perform(async () => {
      await request(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: preview.id, action }) });
      if (action === "commit") await onSaved?.();
      if (action === "commit") { await read(preview.id); setMessage("Supplementary report saved. Financial and contact authorization records were not changed."); }
      else { setSourceRow(null); setPreview(null); setMessage("Supplementary preview cancelled."); }
      await refresh();
    });
  };
  return <section className={styles.panel} aria-labelledby="supp-import-heading" id="supplementary-import" style={{ scrollMarginTop: 100 }}>
    <h2 id="supp-import-heading">Supplementary customer and vehicle details</h2>
    <p className={styles.muted}>Customer and vehicle reports uploaded above appear here. Matched source details appear on existing accounts for verification. Non-active and unmatched records are kept in this separate report archive. No balances, aging, customer links or consent are changed.</p>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {message && <p role="status" className={styles.notice}>{message}</p>}
    {requestedRunId && busy && !preview && <p role="status">Opening supplementary preview...</p>}
    {preview && <>
      <h3>{preview.fileName} · {preview.status.toLowerCase()}</h3>
      <div className={styles.tiles}>
        <div className={styles.tile}>Source rows<strong>{preview.summary.total}</strong></div>
        <div className={styles.tile}>Matched accounts<strong>{preview.summary.matched}</strong></div>
        <div className={styles.tile}>Historical / other<strong>{preview.summary.historical}</strong></div>
        <div className={styles.tile}>Needs review<strong>{preview.summary.review}</strong></div>
      </div>
      <div className={styles.actions}>{[["ALL","All rows"],["MATCHED","Matched"],["READY","Ready to approve"],["APPROVED","Approved"],["NOT_CURRENT","Match changed / not current"],["HISTORICAL","Historical / other"],["REVIEW","Needs review"]].map(([key,label]) => <button key={key} type="button" disabled={busy || uploadBusy || confirming} aria-pressed={filter === key} onClick={() => void perform(() => read(preview.id,key))}>{label}</button>)}</div>
      {preview.approval.current && <div className={styles.actions}>
        <strong>{preview.approval.ready.length} ready · {preview.approval.approvedCount} approved</strong>
        <button type="button" disabled={busy || uploadBusy || confirming || !preview.approval.ready.length} onClick={() => setSelected(preview.approval.ready)}>Select all {preview.approval.ready.length} eligible matches</button>
        <button type="button" disabled={busy || uploadBusy || confirming || !selected.length} onClick={() => setSelected([])}>Clear selection</button>
        <strong>{selected.length} selected</strong>
        {!confirming && <button type="button" className={styles.primary} disabled={busy || uploadBusy || !selected.length} onClick={() => setConfirming(true)}>Review selected matches</button>}
        {confirming && <><span>Approve {selected.length} corroborated source matches only? This does not verify contracts, balances, contact consent or CRM identity.</span><button type="button" disabled={busy} onClick={() => setConfirming(false)}>Back</button><button type="button" className={styles.primary} disabled={busy || uploadBusy || !selected.length} onClick={approve}>Confirm {selected.length} matches</button></>}
      </div>}
      {preview.status === "COMMITTED" && !preview.approval.current && <p className={styles.muted}>Only the current saved supplementary report can be approved. Open the latest report.</p>}
      <div className={styles.tableWrap}><table className={`${styles.table} ${styles.importReviewTable}`}>
        <thead><tr><th>{preview.approval.current ? <input type="checkbox" aria-label="Select eligible matches on this page" disabled={busy || uploadBusy || confirming || !preview.rows.some(r => r.approvalStatus === "READY")} checked={preview.rows.some(r => r.approvalStatus === "READY") && preview.rows.filter(r => r.approvalStatus === "READY").every(r => selected.includes(r.rowNumber))} onChange={e => { const pageRows = preview.rows.filter(r => r.approvalStatus === "READY").map(r => r.rowNumber); setSelected(old => e.target.checked ? [...new Set([...old, ...pageRows])] : old.filter(n => !pageRows.includes(n))); }}/> : "Review"}</th><th>Row</th><th>Deal identifier</th><th>Signer</th><th>Stock</th><th>Source status</th><th>Match review</th><th>Evidence</th></tr></thead>
        <tbody>{preview.rows.map(r => <tr key={r.rowNumber}><td>{r.approvalStatus === "READY" && <input type="checkbox" aria-label={`Select source row ${r.rowNumber}`} checked={selected.includes(r.rowNumber)} disabled={busy || uploadBusy || confirming} onChange={e => setSelected(old => e.target.checked ? [...old,r.rowNumber] : old.filter(n => n !== r.rowNumber))}/>}</td><td>{r.rowNumber}</td><td>{r.values["Deal Identifier"]}</td><td>{r.values["Signer First Name"]} {r.values["Signer Last Name"]}</td><td>{r.values["Vehicle Stock Number"]}</td><td>{r.values["Account Status"]}</td><td><strong>{r.approvalStatus === "APPROVED" ? "Match approved" : r.approvalStatus === "READY" ? r.previouslyApproved ? "Reapprove changed match" : "Ready to approve" : r.approvalStatus === "NOT_CURRENT" ? r.previouslyApproved ? "Previous approval no longer current" : "Not approved / not current" : r.disposition === "HISTORICAL" ? "Historical" : "Needs review"}</strong><br/>{r.accountId ? <a href={"/collections/accounts/" + encodeURIComponent(r.accountId)}>{r.reason}</a> : r.reason}</td><td><button type="button" disabled={busy || uploadBusy || confirming} onClick={() => void perform(async () => setSourceRow(await request<{sourceRow: SupplementalRow; matchApproved: boolean; previouslyApproved: boolean}>(endpoint + "?" + new URLSearchParams({id:preview.id,row:String(r.rowNumber)}))))}>View row</button></td></tr>)}</tbody>
      </table></div>
      {sourceRow && <section className={styles.panel} aria-label="Source row details"><div className={styles.actions}><strong>Source row {sourceRow.sourceRow.rowNumber} — {sourceRow.matchApproved ? "match approved; source fields unverified" : sourceRow.previouslyApproved ? "previous approval no longer current" : "match not approved"}</strong><button type="button" onClick={() => setSourceRow(null)}>Close details</button></div><dl className={styles.accountFacts}>{Object.entries(sourceRow.sourceRow.values).map(([key,value]) => <div key={key}><dt>{key}</dt><dd>{value || "Not reported"}</dd></div>)}</dl></section>}
      {!preview.rows.length && <p>No rows in this view.</p>}
      <div className={styles.actions}><button type="button" disabled={busy || confirming || preview.page <= 1} onClick={() => void perform(() => read(preview.id,filter,preview.page-1))}>Previous</button><span>Page {preview.page} of {preview.pages}</span><button type="button" disabled={busy || confirming || preview.page >= preview.pages} onClick={() => void perform(() => read(preview.id,filter,preview.page+1))}>Next</button></div>
      {preview.status === "PREVIEW" && <div className={styles.actions}><button type="button" className={styles.primary} disabled={busy || uploadBusy} onClick={() => finish("commit")}>Confirm supplementary import</button><button type="button" disabled={busy || uploadBusy} onClick={() => finish("cancel")}>Cancel preview</button></div>}
    </>}
    <h3>Supplementary import archive</h3>
    {runs.length === 0 ? <p className={styles.muted}>No supplementary reports saved.</p> : <div className={styles.tableWrap}><table className={`${styles.table} ${styles.importReviewTable}`}><thead><tr><th>Report date</th><th>File</th><th>Status</th><th>Rows</th><th>Matched</th><th>Historical / other</th><th>Needs review</th></tr></thead><tbody>{runs.map(r => <tr key={r.id}><td>{r.asOfDate}</td><td>{r.status === "CANCELLED" ? r.fileName : <button type="button" disabled={busy || uploadBusy} onClick={() => r.id === requestedRunId ? void perform(() => read(r.id)) : onOpen(r.id)}>{r.fileName}</button>}</td><td>{r.status.toLowerCase()}</td><td>{r.summary.total}</td><td>{r.summary.matched}</td><td>{r.summary.historical}</td><td>{r.summary.review}</td></tr>)}</tbody></table></div>}
  </section>;
}
