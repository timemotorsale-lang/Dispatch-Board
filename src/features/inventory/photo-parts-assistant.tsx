"use client";

import { Camera, Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { DamageKind, PhotoPartCandidate } from "@/server/repair-parts-photo/domain";
import styles from "./photo-parts-assistant.module.css";

const MAX_FILES = 3;
const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

// Re-encode and downscale in the browser: original filenames and EXIF data
// (including GPS) do not travel with these selected analysis images.
async function preparePhoto(file: File) {
  if (!allowedTypes.includes(file.type) || file.size > 15 * 1024 * 1024) throw new Error("Choose JPG, PNG or WebP photos up to 15 MB each.");
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1536 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("The selected photo could not be prepared.");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.82);
    if (!jpeg.startsWith("data:image/jpeg;base64,") || jpeg.length > Math.ceil(2 * 1024 * 1024 / 3) * 4 + 23) throw new Error("Photo is too large after preparation. Choose a smaller photo.");
    return jpeg;
  } finally { image.close(); }
}

type PhotoPartsAssistantProps = {
  repairOrderId: string; onAccept: (parts: { part: string; quantity: number; note?: string }[]) => void; disabled?: boolean;
};

export function PhotoPartsAssistant(props: PhotoPartsAssistantProps) {
  return props.disabled ? null : <PhotoPartsAssistantForOrder key={props.repairOrderId} {...props} />;
}

function PhotoPartsAssistantForOrder({ repairOrderId, onAccept, disabled = false }: PhotoPartsAssistantProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [availability, setAvailability] = useState<"checking" | "enabled" | "unavailable">("checking");
  const [kind, setKind] = useState<DamageKind>("body");
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  const [candidates, setCandidates] = useState<PhotoPartCandidate[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [manualPart, setManualPart] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const endpoint = `/api/repair-parts-photo?repairOrderId=${encodeURIComponent(repairOrderId)}`;

  useEffect(() => {
    if (!open || disabled) return;
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const result = await response.json();
      if (!controller.signal.aborted) setAvailability(response.ok && result.enabled ? "enabled" : "unavailable");
    }).catch(() => { if (!controller.signal.aborted) setAvailability("unavailable"); });
    return () => controller.abort();
  }, [endpoint, disabled, open]);

  function resetResults() { setCandidates([]); setSelected(new Set()); setReviewed(false); setMessage(""); setError(""); }
  async function analyze() {
    if (disabled || availability !== "enabled" || !consent || !files.length || inFlight.current) return;
    inFlight.current = true;
    setBusy(true); resetResults();
    try {
      const photos = await Promise.all(files.map(preparePhoto));
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, consent, photos }) });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.candidates)) throw new Error(data?.error ?? "Photo analysis could not be completed.");
      setCandidates(data.candidates);
      if (!data.candidates.length) setMessage("No clear damaged parts identified. Inspect the vehicle and add parts manually.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Photo analysis failed."); }
    finally { inFlight.current = false; setBusy(false); }
  }

  if (disabled) return null;
  return <section className={styles.assistant}>
    <button type="button" className={styles.disclosure} aria-expanded={open} aria-controls={`${id}-panel`} onClick={() => { if (!open) setAvailability("checking"); setOpen(!open); }}><Camera size={17} /> Photo-assisted parts <ChevronDown size={16} /></button>
    {open && <div id={`${id}-panel`} className={styles.panel}>
      <label>Damage type<select value={kind} disabled={busy} onChange={event => { setKind(event.target.value as DamageKind); resetResults(); }}><option value="body">Body damage</option><option value="mechanical">Mechanical damage</option></select></label>
      <p>Inspect visible damage; verify repair or replacement, VIN fitment and quantity. Photos cannot diagnose hidden damage or mechanical faults.</p>
      {availability === "checking" && <p role="status">Checking photo analysis availability…</p>}
      {availability === "unavailable" && <p role="status">Photo analysis is unavailable. Use the inspection entry below.</p>}
      {availability === "enabled" && <>
        <label>Select photos (1–3 JPG, PNG or WebP)<input ref={picker} type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => {
          resetResults(); setConsent(false);
          const next = Array.from(event.target.files ?? []);
          if (next.length > MAX_FILES || next.some(file => !allowedTypes.includes(file.type) || file.size > 15 * 1024 * 1024)) { setFiles([]); event.target.value = ""; setError("Choose up to three JPG, PNG or WebP photos, 15 MB each."); return; }
          setFiles(next);
        }} /></label>
        <label className={styles.check}><input type="checkbox" checked={consent} disabled={busy || !files.length} onChange={event => setConsent(event.target.checked)} /> I confirm these damage-only photos may be sent to the configured AI service. No people, plates, VINs or documents.</label>
        <button className={styles.primary} type="button" disabled={busy || !consent || !files.length} onClick={analyze}>{busy ? "Analyzing…" : "Analyze photos"}</button>
        <p>Photos are not saved to the repair order here. Use Attach document / photo to retain repair evidence.</p>
      </>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {candidates.length > 0 && <fieldset className={styles.candidates}>
        <legend>Suggested parts — review before adding</legend>
        {candidates.map((candidate, index) => <label key={candidate.part} className={styles.candidate}><input type="checkbox" checked={selected.has(index)} onChange={event => {
          const next = new Set(selected); if (event.target.checked) next.add(index); else next.delete(index); setSelected(next); setReviewed(false);
        }} /><span><strong>{candidate.part}</strong><small>{candidate.note}</small></span></label>)}
        <label className={styles.check}><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} /> I have reviewed the selected candidates and will verify them before sourcing.</label>
        <button className={styles.primary} type="button" disabled={!selected.size || !reviewed} onClick={() => {
          onAccept(candidates.filter((_, index) => selected.has(index))); resetResults(); setFiles([]); setConsent(false); if (picker.current) picker.current.value = "";
          setMessage("Selected candidates sent to Needed parts. Review and save them there.");
        }}><Check size={15} /> Add selected ({selected.size}) to Needed parts</button>
      </fieldset>}
      <details className={styles.manual} open={availability === "unavailable" ? true : undefined}>
        <summary>Enter inspected parts manually</summary>
        <p>{kind === "body" ? "Check the affected panel, side, adjacent trim and attachments." : "Check visible damage and document technician test results before identifying the failed component."}</p>
        <label>Part name<input maxLength={120} value={manualPart} onChange={event => setManualPart(event.target.value)} placeholder="Part identified by staff" /></label>
        <label>Inspection note (optional)<input maxLength={220} value={manualNote} onChange={event => setManualNote(event.target.value)} /></label>
        <button type="button" className={styles.secondary} disabled={!manualPart.trim() || busy} onClick={() => {
          onAccept([{ part: manualPart.trim(), quantity: 1, note: manualNote.trim() || undefined }]); setManualPart(""); setManualNote(""); setMessage("Part sent to Needed parts. Review and save it there.");
        }}>Add inspected part</button>
      </details>
      {message && <p role="status">{message}</p>}
    </div>}
  </section>;
}
