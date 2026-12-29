"use client";

import { useRef, useState } from "react";
import styles from "./needed-part-actions.module.css";

type Demand = { id: string; status: string; quantityRequired: number; quantityReserved: number; notes?: string | null; version?: number; part: { partNumber: string; description: string } };
type Mode = "edit" | "cancel" | "restore";

export function NeededPartActions({ repairOrderId, demand, disabled, onMutation, onBusyChange }: { repairOrderId: string; demand: Demand; disabled?: boolean; onMutation: () => Promise<void>; onBusyChange?: (busy:boolean) => void }) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [expectedVersion, setExpectedVersion] = useState<number | undefined>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const attempt = useRef<{fingerprint:string; key:string} | null>(null);
  const guard = useRef(false);
  const eligible = demand.status === "CANCELLED" || (demand.status === "OPEN" && demand.quantityReserved === 0);
  if (!eligible || typeof demand.version !== "number") return null;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mode || guard.current || disabled) return;
    const fields = new FormData(event.currentTarget);
    const payload = { mode, expectedDemandVersion: expectedVersion, reason: String(fields.get("reason")).trim(), ...(mode === "edit" ? { description: String(fields.get("description")).trim(), partNumber: String(fields.get("partNumber")).trim(), quantityRequired: Number(fields.get("quantity")), notes: String(fields.get("notes")).trim() } : {}) };
    const fingerprint = JSON.stringify(payload);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    guard.current = true; setBusy(true); onBusyChange?.(true); setError(false); setMessage("");
    try {
      const response = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/parts/${encodeURIComponent(demand.id)}`, { method:"PATCH", headers:{"Content-Type":"application/json"}, body:JSON.stringify({...payload,idempotencyKey:attempt.current.key}) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to save needed part.");
      setMode(null);
      setMessage(mode === "edit" ? "Needed part updated." : mode === "cancel" ? "Need cancelled; record retained." : "Need restored.");
      try { await onMutation(); } catch { setError(true); setMessage("Saved. Refresh the parts list before continuing."); }
    } catch (err) { setError(true); setMessage(err instanceof Error ? err.message : "Unable to save needed part."); }
    finally { guard.current = false; setBusy(false); onBusyChange?.(false); }
  }
  function choose(next:Mode) { setExpectedVersion(demand.version); setMode(next); setMessage(""); setError(false); }
  return <div className={styles.actions}>
    {!disabled && <details><summary aria-label={`Actions for ${demand.part.description}`}>Actions</summary><div className={styles.buttons}>
      {demand.status === "CANCELLED" ? <button type="button" disabled={busy} onClick={() => choose("restore")}>Restore need</button> : <><button type="button" disabled={busy} onClick={() => choose("edit")}>Edit need</button><button type="button" disabled={busy} onClick={() => choose("cancel")}>Cancel need</button></>}
    </div></details>}
    {mode && <form key={mode} className={styles.form} aria-label={mode === "edit" ? "Edit needed part" : mode === "cancel" ? "Cancel needed part" : "Restore needed part"} onSubmit={event => void submit(event)}>
      <fieldset disabled={disabled || busy}>
        {mode === "edit" && <><div className={styles.grid}>
          <label>Part description<input name="description" required maxLength={200} defaultValue={demand.part.description}/></label>
          <label>Part number<input name="partNumber" required maxLength={100} defaultValue={demand.part.partNumber}/></label>
          <label>Qty<input name="quantity" type="number" min={1} max={99999} required defaultValue={demand.quantityRequired}/></label>
        </div><label>Notes<input name="notes" maxLength={500} defaultValue={demand.notes ?? ""}/></label></>}
        <p>{mode === "edit" ? "Resolve existing quotes, purchases or allocations before changing the need. Shared catalog parts cannot be relabelled here." : mode === "cancel" ? "Remove this need from active work; keep its history." : "Restore this need as open without recreating procurement or stock."}</p>
        <label>Reason<input name="reason" required maxLength={500} /></label>
        <div className={styles.buttons}><button type="submit">{busy ? "Saving..." : mode === "edit" ? "Save changes" : mode === "cancel" ? "Confirm cancellation" : "Confirm restoration"}</button><button type="button" onClick={() => setMode(null)}>Back</button></div>
      </fieldset>
    </form>}
    {message && <p role={error ? "alert" : "status"}>{message}</p>}
  </div>;
}
