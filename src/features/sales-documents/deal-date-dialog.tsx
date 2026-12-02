"use client";

import { useEffect, useRef, useState } from "react";
import type { DealDateField } from "@/lib/deal-date-corrections";
import styles from "./sales-documents-workspace.module.css";

export function DealDateDialog({ id, dealNumber, revision, jacketId, field, previousDate, onClose }: {
  id: string; dealNumber: string; revision: number; jacketId?: string; field: DealDateField; previousDate: string; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [date, setDate] = useState(previousDate), [reason, setReason] = useState(""), [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const label = field === "SOLD" ? "sold date" : "delivery date";
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={styles.dialog} aria-label={`Correct ${label}`} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <h2>Correct {label}</h2>
    <p>Deal #{dealNumber} · Current date {previousDate}. This does not change the deal status or verification record.</p>
    <form className={styles.form} onSubmit={async event => {
      event.preventDefault();
      if (busy || !confirmed || !reason.trim() || date === previousDate) return;
      setBusy(true); setError("");
      try {
        const res = await fetch("/api/crm/v1/deal-drafts", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          id, revision, jacketId, action: "CORRECT_DEAL_DATE", field, previousDate, businessDate: date, note: reason, confirmed,
        }) });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error ?? "The correction could not be saved.");
        window.location.reload();
      } catch (failure) { setError(failure instanceof Error ? failure.message : "The correction could not be saved."); setBusy(false); }
    }}>
      <label>Corrected {label}<input type="date" required value={date} onChange={event => { setDate(event.target.value); setConfirmed(false); }} /></label>
      <label>Reason<textarea required maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <label><span><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> I confirm the corrected {label}.</span></label>
      {error && <p role="alert">{error}</p>}
      <div className={styles.actions}><button type="submit" disabled={busy || !confirmed || !date || date === previousDate || !reason.trim()}>{busy ? "Saving…" : "Save corrected date"}</button><button type="button" disabled={busy} onClick={onClose}>Cancel</button></div>
    </form>
  </dialog>;
}
