"use client";

import { useRef, useState } from "react";
import { RENTAL_OPERATIONS_CHANGED } from "@/lib/rental-operations";
import styles from "./deal-draft-workspace.module.css";

export function TestDriveHandoffConfirmation({ draftId, jacketId, customerName, disabled }: { draftId: string; jacketId: string; customerName: string; disabled: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  return <>
    <button type="button" disabled={disabled || busy} onClick={() => { setError(""); dialog.current?.showModal(); }}>Confirm test drive out</button>
    <dialog ref={dialog} className={styles.archiveDialog} aria-label="Confirm actual test-drive departure" onCancel={event => { if (busy) event.preventDefault(); }}>
      <h2>Confirm actual departure</h2>
      <p>{customerName} · Record an already-completed handoff using the reviewed checkout documents. This is not permission to release a vehicle.</p>
      <form className={styles.handoffForm} onSubmit={async event => {
        event.preventDefault(); if (busy) return;
        const values = new FormData(event.currentTarget);
        const payload = { action: "RECONCILE_HANDOFF", jacketId, departureAt: values.get("departureAt"), dueBack: values.get("dueBack"), odometer: values.get("odometer"), note: values.get("note"), physicalHandover: values.get("confirmed") === "on", keysVerified: values.get("confirmed") === "on" };
        const serialized = JSON.stringify(payload);
        if (attempt.current?.payload !== serialized) attempt.current = { payload: serialized, key: crypto.randomUUID() };
        setBusy(true); setError("");
        try {
          const response = await fetch(`/api/crm/v1/test-drives/${encodeURIComponent(draftId)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, operationKey: attempt.current.key }) });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "Could not record the handoff.");
          dialog.current?.close();
          window.dispatchEvent(new Event(RENTAL_OPERATIONS_CHANGED));
        } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not record the handoff. Retry with the same details."); }
        finally { setBusy(false); }
      }}>
        <label>Actual departure (Central)<input required type="datetime-local" name="departureAt" disabled={busy} /></label>
        <label>Expected return (Central)<input required type="datetime-local" name="dueBack" disabled={busy} /></label>
        <label>Checkout odometer<input required type="number" min="0" step="1" name="odometer" disabled={busy} /></label>
        <label>Evidence / reason<textarea required name="note" maxLength={1000} rows={2} disabled={busy} placeholder="How the actual departure was confirmed" /></label>
        <label className={styles.handoffCheck}><input required type="checkbox" name="confirmed" disabled={busy} />I confirm the vehicle and keys were handed to this customer, and the reviewed agreement, driver license, insurance and condition record apply to this departure.</label>
        {error && <p role="alert">{error}</p>}
        <div className={styles.commands}><button type="submit" disabled={busy}>{busy ? "Saving…" : "Confirm departure"}</button><button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button></div>
      </form>
    </dialog>
  </>;
}
