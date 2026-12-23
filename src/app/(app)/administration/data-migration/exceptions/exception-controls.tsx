"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { listMigrationExceptions } from "@/server/migration/exception-center";
import styles from "@/features/collections/ui/collections.module.css";

type Row = Awaited<ReturnType<typeof listMigrationExceptions>>["rows"][number];
async function post(data: Record<string, unknown>) {
  const response = await fetch("/api/administration/data-migration/exceptions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Unable to save. Refresh before retrying.");
  return result;
}

export function ExceptionSync() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function sync() {
    setBusy(true); setMessage("");
    try { const result = await post({ action: "SYNC" }); setMessage(`Added ${result.created} exceptions; verified ${result.recovered} recoveries.`); router.refresh(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Unable to synchronize."); }
    finally { setBusy(false); }
  }
  return <div><button className={styles.primary} disabled={busy} onClick={sync}>{busy ? "Checking receipts..." : "Scan recent receipts"}</button>{message && <p role="status" className={styles.muted}>{message}</p>}</div>;
}

const evidenceLabel = (e: string) => e.replace("Account phone", "Directory phone").replace("Supplementary signer phone", "Directory home phone").replace("Account email", "Directory email");

export function HistoricalExceptionRestore({ receiptId }: { receiptId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function restore(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setMessage("");
    try {
      const body = new FormData(e.currentTarget);
      body.set("receiptId", receiptId);
      const response = await fetch("/api/administration/data-migration/exceptions/restore", { method: "POST", body });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to restore row evidence.");
      setMessage(`Restored ${result.restored} excluded rows; ${result.alreadyPresent} were already present.`);
      router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to restore row evidence."); }
    finally { setBusy(false); }
  }
  return <form onSubmit={restore}><label>Original customer directory (.csv / .xlsx)<input type="file" name="file" accept=".csv,.xlsx" required disabled={busy}/></label><p className={styles.muted}>The original file digest and creation audit must match. No customer data is imported again.</p><button className={styles.primary} disabled={busy}>{busy ? "Checking original file..." : "Restore excluded row evidence"}</button>{message && <p role="status">{message}</p>}</form>;
}

export function ExceptionReview({ row }: { row: Row }) {
  const router = useRouter();
  const candidate = row.candidates.length === 1 && row.candidates[0].suggested && row.candidates[0].corroborated ? row.candidates[0] : null;
  const [action, setAction] = useState(row.status === "REVIEWED" ? "REOPEN" : "RETAIN_EXCLUDED");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || done) return;
    setBusy(true); setMessage("");
    try {
      await post({ id: row.id, version: row.version, action, reason, confirmed, customerId: candidate?.id, evidenceKey: row.evidenceKey });
      setDone(true); setMessage("Review saved."); router.refresh();
    } catch(error) { setMessage(error instanceof Error ? error.message : "Unable to save. Refresh before retrying."); }
    finally { setBusy(false); }
  }
  if (row.status === "RESOLVED") return <span>{row.resolutionReason}</span>;
  return <details>
    <summary>Review exception</summary>
    {row.status === "REVIEWED" && <p className={styles.muted}>Previous disposition: {row.resolutionReason}</p>}
    <form className={styles.form} onSubmit={save}>
      {row.candidates.length > 0 && <div className={styles.wide}>
        <strong>Current CRM candidates</strong>
        {row.candidates.map(c => <p key={c.id}><Link href={`/crm-next/customers/${encodeURIComponent(c.id)}`}>{c.displayName} · {c.customerNumber}</Link><br/><small>{c.evidence.map(evidenceLabel).join(" · ")}</small>{c.conflicts.length > 0 && <><br/><small className={styles.warning}>{c.conflicts.map(evidenceLabel).join(" · ")}</small></>}</p>)}
      </div>}
      <label className={styles.wide}>Disposition
        <select value={action} onChange={e => { setAction(e.target.value); setConfirmed(false); }} disabled={busy || done}>
          {row.status === "REVIEWED" ? <option value="REOPEN">Reopen for further review</option> : <><option value="RETAIN_EXCLUDED">Reviewed; keep excluded / unresolved</option>{candidate && <option value="VERIFIED_DUPLICATE">Verified existing customer (no merge)</option>}</>}
        </select>
      </label>
      {action === "VERIFIED_DUPLICATE" && <label className={`${styles.wide} ${styles.check}`}><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy || done}/>I verified the existing customer against an independent identity record.</label>}
      <label className={styles.wide}>Evidence / next step<textarea required minLength={10} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} disabled={busy || done} placeholder="Describe the evidence or next action. Do not include sensitive numbers." /></label>
      <button className={styles.primary} disabled={busy || done || reason.trim().length < 10 || (action === "VERIFIED_DUPLICATE" && !confirmed)}>{busy ? "Saving..." : "Save disposition"}</button>
      {message && <p className={styles.wide} role="status">{message}</p>}
    </form>
  </details>;
}
