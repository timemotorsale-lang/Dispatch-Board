"use client";
import { useEffect, useState } from "react";
import type { SupplementalRow } from "../import/supplemental";
import styles from "./collections.module.css";

type Summary = { total: number; matched: number; historical: number; review: number };
type Run = { id: string; fileName: string; status: string; asOfDate: string; summary: Summary };
type PreviewRow = Omit<SupplementalRow, "values"> & { values: Pick<SupplementalRow["values"], "Deal Identifier" | "Signer First Name" | "Signer Last Name" | "Vehicle Stock Number" | "Account Status"> };
type Preview = Run & { page: number; pages: number; rows: PreviewRow[] };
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
  const [sourceRow, setSourceRow] = useState<SupplementalRow | null>(null);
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
        .then(result => { if (active) { setPreview(result); if (result.status === "COMMITTED") setMessage("This supplementary report is already saved. No duplicate import or financial changes were made."); } })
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
    setSourceRow(null); setFilter(selected); setPreview(result);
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
      <div className={styles.actions}>{[["ALL","All rows"],["MATCHED","Matched"],["HISTORICAL","Historical / other"],["REVIEW","Needs review"]].map(([key,label]) => <button key={key} type="button" disabled={busy || uploadBusy} aria-pressed={filter === key} onClick={() => void perform(() => read(preview.id,key))}>{label}</button>)}</div>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th>Row</th><th>Deal identifier</th><th>Signer</th><th>Stock</th><th>Source status</th><th>Result</th><th>Evidence</th></tr></thead>
        <tbody>{preview.rows.map(r => <tr key={r.rowNumber}><td>{r.rowNumber}</td><td>{r.values["Deal Identifier"]}</td><td>{r.values["Signer First Name"]} {r.values["Signer Last Name"]}</td><td>{r.values["Vehicle Stock Number"]}</td><td>{r.values["Account Status"]}</td><td>{r.accountId ? <a href={"/collections/accounts/" + encodeURIComponent(r.accountId)}>{r.reason}</a> : r.reason}</td><td><button type="button" disabled={busy || uploadBusy} onClick={() => void perform(async () => setSourceRow((await request<{sourceRow: SupplementalRow}>(endpoint + "?" + new URLSearchParams({id:preview.id,row:String(r.rowNumber)}))).sourceRow))}>View row</button></td></tr>)}</tbody>
      </table></div>
      {sourceRow && <section className={styles.panel} aria-label="Source row details"><div className={styles.actions}><strong>Source row {sourceRow.rowNumber} — unverified</strong><button type="button" onClick={() => setSourceRow(null)}>Close details</button></div><dl className={styles.accountFacts}>{Object.entries(sourceRow.values).map(([key,value]) => <div key={key}><dt>{key}</dt><dd>{value || "Not reported"}</dd></div>)}</dl></section>}
      {!preview.rows.length && <p>No rows in this view.</p>}
      <div className={styles.actions}><button type="button" disabled={busy || preview.page <= 1} onClick={() => void perform(() => read(preview.id,filter,preview.page-1))}>Previous</button><span>Page {preview.page} of {preview.pages}</span><button type="button" disabled={busy || preview.page >= preview.pages} onClick={() => void perform(() => read(preview.id,filter,preview.page+1))}>Next</button></div>
      {preview.status === "PREVIEW" && <div className={styles.actions}><button type="button" className={styles.primary} disabled={busy || uploadBusy} onClick={() => finish("commit")}>Confirm supplementary import</button><button type="button" disabled={busy || uploadBusy} onClick={() => finish("cancel")}>Cancel preview</button></div>}
    </>}
    <h3>Supplementary import archive</h3>
    {runs.length === 0 ? <p className={styles.muted}>No supplementary reports saved.</p> : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Report date</th><th>File</th><th>Status</th><th>Rows</th><th>Matched</th><th>Historical / other</th><th>Needs review</th></tr></thead><tbody>{runs.map(r => <tr key={r.id}><td>{r.asOfDate}</td><td>{r.status === "CANCELLED" ? r.fileName : <button type="button" disabled={busy || uploadBusy} onClick={() => r.id === requestedRunId ? void perform(() => read(r.id)) : onOpen(r.id)}>{r.fileName}</button>}</td><td>{r.status.toLowerCase()}</td><td>{r.summary.total}</td><td>{r.summary.matched}</td><td>{r.summary.historical}</td><td>{r.summary.review}</td></tr>)}</tbody></table></div>}
  </section>;
}
