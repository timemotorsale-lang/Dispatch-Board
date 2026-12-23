"use client";
import Link from "next/link";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { DirectoryDecision } from "@/server/crm-next/customer-directory-import-parser";
import type { MigrationReceipt } from "@/server/migration/receipt-domain";
import styles from "@/features/collections/ui/collections.module.css";

type Result = { status: "PREVIEW" | "COMMITTED"; reportDate: string; summary: { total: number; new: number; existing: number; review: number }; rows: DirectoryDecision[]; token: string | null };

export function CustomerDirectoryImportScreen({ receipts, selectedReceipt }: { receipts: MigrationReceipt[]; selectedReceipt?: string }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [page, setPage] = useState(1);
  async function submit(confirm = false) {
    if (!file || busy || (confirm && !result?.token)) return;
    setBusy(true); setError("");
    try {
      const form = new FormData(); form.set("file", file);
      if (confirm && result?.token) form.set("confirmToken", result.token);
      const response = await fetch("/api/crm-next/customers/import", { method: "POST", body: form, cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Import unavailable.");
      setResult(body); setPage(1); setFilter("ALL");
      if (body.status === "COMMITTED") router.refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Import unavailable."); setResult(null); }
    finally { setBusy(false); }
  }
  const rows = result?.rows.filter(r => filter === "ALL" || r.result === filter) ?? [];
  return <div style={{ maxWidth: 1300, margin: "24px auto", padding: "0 16px" }}>
    <section className={styles.panel}>
      <Link href="/crm-next/customers">← Customer Records</Link>
      <h1>Import customer directory</h1>
      <div className={styles.actions}><Link href="/administration/data-migration">Migration Center</Link><Link href="/administration/data-migration/jobs">Background staging</Link><Link href="/administration/data-migration/exceptions">Import exceptions</Link><a href="#import-receipts">Saved import receipts</a></div>
      <p>Upload DealerCenter’s printed <strong>All Customers</strong> Excel report or a customer-only CSV/Excel export from another application. Existing and ambiguous identities are skipped; no loans, balances, marketing permissions or consent are imported.</p>
      <details><summary>CSV / Excel customer template</summary><p>Use these columns: Customer Name, Phone, Home Phone, Email, Report Date. Include the same actual report date on every row (YYYY-MM-DD). Phone, Home Phone and Email columns are optional, but rows without a usable contact require review. Remove other columns.</p><a download="customer-directory-template.csv" href="data:text/csv;charset=utf-8,Customer%20Name%2CPhone%2CHome%20Phone%2CEmail%2CReport%20Date%0D%0A">Download CSV template</a></details>
      <label>Customer directory file <input type="file" accept=".xlsx,.csv" disabled={busy} onChange={e => { setFile(e.target.files?.[0] ?? null); setResult(null); setError(""); }} /></label>
      <div className={styles.actions}><button type="button" className={styles.primary} disabled={!file || busy} onClick={() => void submit()}>{busy ? "Working…" : "Preview customers"}</button></div>
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </section>
    {result && <section className={styles.panel}>
      <h2>{result.status === "COMMITTED" ? "Customer import saved" : "Review customer import"} · {result.reportDate}</h2>
      <div className={styles.tiles}>{[["Customer records",result.summary.total],[result.status === "COMMITTED" ? "Created" : "Ready to create",result.summary.new],["Possible existing — skipped",result.summary.existing],["Needs review — skipped",result.summary.review]].map(([label,value]) => <div className={styles.tile} key={label}>{label}<strong>{value}</strong></div>)}</div>
      {result.status === "PREVIEW" ? <>
        <div className={styles.actions}>{[["ALL","All records"],["NEW","Ready"],["EXISTING","Possible existing"],["REVIEW","Needs review"]].map(([key,label]) => <button key={key} type="button" disabled={busy} aria-pressed={filter === key} onClick={() => {setFilter(key);setPage(1);}}>{label}</button>)}</div>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Source row</th><th>Customer</th><th>Phone</th><th>Email</th><th>Result</th></tr></thead><tbody>{rows.slice((page-1)*50,page*50).map(r => <tr key={r.row}><td>{r.row}</td><td>{r.name}</td><td>{r.phone ?? "—"}</td><td>{r.email ?? "—"}</td><td>{r.reason}</td></tr>)}</tbody></table></div>
        <div className={styles.actions}><button type="button" disabled={busy || page <= 1} onClick={() => setPage(p=>p-1)}>Previous</button><span>Page {page} of {Math.max(1, Math.ceil(rows.length/50))}</span><button type="button" disabled={busy || page*50 >= rows.length} onClick={() => setPage(p=>p+1)}>Next</button></div>
        <div className={styles.actions}><button type="button" className={styles.primary} disabled={busy || result.summary.new === 0} onClick={() => void submit(true)}>Confirm and create {result.summary.new} customers</button><button type="button" disabled={busy} onClick={() => setResult(null)}>Cancel preview</button></div>
      </> : <p role="status">The saved batch is retained in import receipts below. <Link href="/crm-next/customers">Open Customer Records</Link>.</p>}
    </section>}
    <section className={styles.panel} id="import-receipts" style={{ scrollMarginTop: 100 }}>
      <h2>Saved customer import receipts</h2>
      <p className={styles.muted}>Committed customer directory batches. Counts reflect the decisions saved at import time, not current CRM record counts. Existing and review rows were not created.</p>
      {selectedReceipt && !receipts.some(r => r.id === selectedReceipt) ? <p role="status">The requested receipt was not found in this company.</p> : null}
      {!receipts.length ? <p>No customer directory imports saved.</p> : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Report</th><th>Saved</th><th>Status</th><th>Records</th><th>Created</th><th>Existing skipped</th><th>Review skipped</th></tr></thead><tbody>{receipts.map(r => <tr key={r.id}><td><a href={`?receipt=${encodeURIComponent(r.id)}#receipt-${r.id}`}>{r.fileName}</a><div><small>Report date: {r.reportDate ?? "Not recorded"}</small></div></td><td>{r.committedAt ? new Date(r.committedAt).toLocaleString("en-US", { timeZone: "America/Chicago" }) : "—"}</td><td><span className={`${styles.badge} ${styles.badgeGood}`}>Saved</span></td><td>{r.counts.total ?? "—"}</td><td>{r.counts.created ?? "—"}</td><td>{r.counts.existing ?? "—"}</td><td>{r.counts.review ?? "—"}</td></tr>)}</tbody></table></div>}
      {receipts.filter(r => r.id === selectedReceipt).map(r => <section className={styles.panel} key={r.id} id={`receipt-${r.id}`} style={{ scrollMarginTop: 100 }}>
        <h3>Import receipt: {r.fileName}</h3>
        <p>Receipt ID: {r.id} · Destination: CRM Customer Records · Status: Saved</p>
        <div className={styles.tiles}>{[["Business records",r.counts.total],["New customers",r.counts.created],["Existing skipped",r.counts.existing],["Review skipped",r.counts.review]].map(([label,value]) => <div className={styles.tile} key={label}>{label}<strong>{value ?? "—"}</strong></div>)}</div>
        <p>No financial balances, contact consent, or account relationships were changed by this batch.</p>
      </section>)}
    </section>
  </div>;
}
