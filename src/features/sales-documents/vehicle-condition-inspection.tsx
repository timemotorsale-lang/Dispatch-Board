"use client";
import { useEffect, useState } from "react";
import { AREAS, STATUS, markRemainingGood, validate, type Area, type Entries, type Identity, type Status } from "./vehicle-condition-report";
import styles from "./vehicle-condition-inspection.module.css";

export function VehicleConditionInspection({ identity, disabled, baselineHref, onSave, onCancel }: { identity: Identity; disabled: boolean; baselineHref?: string; onSave: (entries: Entries) => Promise<void>; onCancel: () => void }) {
  const [entries,setEntries] = useState<Entries>({}), [error,setError] = useState("");
  const selected = AREAS.filter(area => entries[area]).length;
  useEffect(() => {
    if (!selected) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [selected]);
  function select(area: Area,status: Status) { setEntries(current => ({ ...current,[area]: { status,note: status === "good" ? "" : current[area]?.note ?? "",photo: status === "good" ? undefined : current[area]?.photo } })); }
  return <form className={styles.form} aria-label={`${identity.phase === "RETURN" ? "Return" : "Checkout"} vehicle condition inspection`} onSubmit={async event => {
    event.preventDefault(); if (disabled) return; setError("");
    try { validate(entries); await onSave(entries); } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not save inspection."); }
  }}>
    <div className={styles.header}><div><strong>Vehicle condition · {identity.phase === "RETURN" ? "Return" : "Checkout"}</strong><small>{identity.vehicleReference} · Deal {identity.dealNumber}</small></div><span aria-live="polite">{selected}/{AREAS.length} inspected</span></div>
    {baselineHref && <a href={baselineHref} target="_blank" rel="noreferrer">View checkout inspection for comparison</a>}
    <div className={styles.header}><span>Good · Has issues · Damaged</span><button type="button" disabled={disabled || selected === AREAS.length} onClick={() => { if (window.confirm("Confirm all remaining areas were visually inspected and found good.")) setEntries(markRemainingGood); }}>Mark remaining good</button></div>
    <div className={styles.grid}>{AREAS.map(area => { const entry = entries[area]; return <fieldset key={area} className={styles.area} disabled={disabled}><legend>{area}</legend><div className={styles.options}>{(Object.keys(STATUS) as Status[]).map(status => <label key={status} data-status={status} className={styles.option}><input type="radio" name={`condition-${area}`} checked={entry?.status === status} onChange={() => select(area,status)} /><span>{status === "issue" ? "Issues" : STATUS[status]}</span></label>)}</div>
      {entry && entry.status !== "good" && <div className={styles.details}><label>Damage / issue note<input value={entry.note} maxLength={180} required onChange={event => setEntries(current => ({ ...current,[area]: { ...entry,note:event.target.value } }))} /></label><label>Photo (optional)<input key={entry.photo ? entry.photo.name : "empty"} type="file" accept="image/jpeg,image/png" capture="environment" onChange={event => setEntries(current => ({ ...current,[area]: { ...entry,photo:event.target.files?.[0] } }))} /></label>{entry.photo && <button type="button" onClick={() => setEntries(current => ({ ...current,[area]: { ...entry,photo:undefined } }))}>Remove {entry.photo.name}</button>}</div>}</fieldset>; })}</div>
    {error && <p role="alert">{error}</p>}
    <div className={styles.footer}><button type="submit" className={styles.save} disabled={disabled}>{disabled ? "Saving…" : "Save condition report"}</button><button type="button" disabled={disabled} onClick={() => { if (!selected || window.confirm("Discard this unsaved inspection?")) onCancel(); }}>Cancel</button><small>Saved reports require staff review before the checklist is resolved.</small></div>
  </form>;
}
