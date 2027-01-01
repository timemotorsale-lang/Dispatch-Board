"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export function VehicleFactEditor({ vehicleId, version, locationId, kind, value, unit = "MILES", editable, observationId = null }: {
  vehicleId: string; version: number; locationId: string | null; kind: "color" | "odometer"; value: string | null; unit?: string; editable: boolean; observationId?: string | null;
}) {
  const router = useRouter(), id = useId();
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(value ?? ""), [draftUnit, setDraftUnit] = useState(unit);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [failed, setFailed] = useState(false);
  const [correction, setCorrection] = useState(false), [correctionReason, setCorrectionReason] = useState("");
  const pending = useRef<{ signature: string; payload: Record<string, unknown> } | null>(null);
  const label = kind === "color" ? "color" : "mileage";
  async function save() {
    const text = draft.trim();
    if (!text || busy || !editable) return;
    if (kind === "odometer" && (!/^\d+$/.test(text) || Number(text) > 2147483647)) { setFailed(true); setNotice("Enter a non-negative whole number."); return; }
    if (correction && (!observationId || !correctionReason.trim())) { setFailed(true); setNotice("Enter the reason for correcting the recorded reading."); return; }
    const data = kind === "color" ? { action: "CORRECT_COLOR", color: text } : { action: "RECORD_ODOMETER", reading: Number(text), unit: draftUnit, sourceCode: "MANAGER_UI", ...(correction && observationId ? { correctionOfId: observationId, correctionReason: correctionReason.trim() } : {}) };
    const signature = JSON.stringify(data);
    if (pending.current?.signature !== signature) pending.current = { signature, payload: { ...data, expectedVersion: version, locationId, idempotencyKey: crypto.randomUUID(), reason: correction ? correctionReason.trim() : kind === "color" ? "Update vehicle color from vehicle identity." : "Record current odometer from vehicle details.", ...(kind === "odometer" ? { observedAt: new Date().toISOString() } : {}) } };
    setBusy(true); setNotice(""); setFailed(false);
    try {
      const resp = await fetch(`/api/vehicles/${encodeURIComponent(vehicleId)}/commands`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.current.payload) });
      const result = await resp.json();
      if (!resp.ok) { if (resp.status === 409) { pending.current = null; router.refresh(); } throw new Error(result.error || "Vehicle update could not be saved."); }
      const saved = result.result ?? result;
      pending.current = null;
      setEditing(false);
      if (saved.status === "EXCEPTION") { setFailed(true); setNotice("Mileage recorded for exception review; current displayed mileage has not changed."); }
      else { setNotice(kind === "color" ? "Color saved." : "Mileage saved."); }
      router.refresh();
    } catch (error) { setFailed(true); setNotice(error instanceof Error ? error.message : "Unable to confirm save. Retry unchanged."); }
    finally { setBusy(false); }
  }
  if (!editable) return null;
  return <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
    {editing ? <><label htmlFor={id}>{kind === "color" ? "Vehicle color" : "Current odometer"}</label><input id={id} value={draft} maxLength={kind === "color" ? 100 : 10} inputMode={kind === "odometer" ? "numeric" : "text"} disabled={busy} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void save(); } }} />
      {kind === "odometer" && <label>Unit<select value={draftUnit} disabled={busy} onChange={event => setDraftUnit(event.target.value)}><option value="MILES">Miles</option><option value="KILOMETERS">Kilometers</option></select></label>}
      {kind === "odometer" && observationId && <><label><input type="checkbox" checked={correction} disabled={busy} onChange={event => setCorrection(event.target.checked)}/> Correct an incorrect recorded reading</label>{correction && <label>Correction reason<input value={correctionReason} maxLength={200} disabled={busy} onChange={event => setCorrectionReason(event.target.value)}/></label>}</>}
      <button type="button" disabled={busy || !draft.trim() || (correction && !correctionReason.trim())} onClick={() => void save()}>{busy ? "Saving…" : `Save ${label}`}</button><button type="button" disabled={busy} onClick={() => { setEditing(false); setNotice(""); }}>Cancel</button></> : <button type="button" onClick={() => { setDraft(value ?? ""); setDraftUnit(unit); setCorrection(false); setCorrectionReason(""); setEditing(true); setNotice(""); }}>{value ? "Edit" : "Add"} {label}</button>}
      {notice && <span role={failed ? "alert" : "status"}>{notice}</span>}
  </div>;
}
