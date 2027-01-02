"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Download, Film, Upload, X } from "lucide-react";
import type { SalesMediaItem } from "@/server/vehicle-360/sales-media-domain";
import { montageSources, renderVehicleMontage } from "./vehicle-media-montage";
import { approvedVideoScript, videoDraftSelection } from "@/lib/sales-video-assistant";
import styles from "./vehicle-media-video-tool.module.css";

type Props = {
  vehicleId: string;
  photos: SalesMediaItem[];
  title: string;
  canManage: boolean;
  capacityFull?: boolean;
  busy: boolean;
  onSave: (file: File) => void;
  onCapture: () => void;
  onUpload: () => void;
};

export function VehicleMediaVideoTool({ vehicleId, photos, title, canManage, capacityFull = false, busy, onSave, onCapture, onUpload }: Props) {
  const [format, setFormat] = useState<"landscape" | "vertical">("landscape");
  const [seconds, setSeconds] = useState(30);
  const [script, setScript] = useState("Explore this vehicle.\nVisit Time Motor Sales to learn more.");
  const [narration, setNarration] = useState<File | undefined>();
  const [ai, setAi] = useState<{ enabled: boolean; drafts: string[] }>();
  const [assist, setAssist] = useState("");
  const [voice, setVoice] = useState("nova");
  const [aiNarration, setAiNarration] = useState(false);
  const [autoOrder, setAutoOrder] = useState<string[]>([]);
  const assistantAbort = useRef<AbortController | null>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [preview, setPreview] = useState<{ file: File; href: string; sourceIds: string[] }>();
  const [sent, setSent] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const renderAbort = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      renderAbort.current?.abort();
      assistantAbort.current?.abort();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);
  const available = photos.filter(photo => photo.href && photo.contentType.startsWith("image/"));
  const availableCount = available.length;
  const picked = available.filter(photo => !excluded.includes(photo.id));
  const rank = new Map(autoOrder.map((id, index) => [id, index]));
  const sources = montageSources([...picked].sort((a, b) => (rank.get(a.id) ?? autoOrder.length) - (rank.get(b.id) ?? autoOrder.length)), seconds);
  const rendering = !!progress;
  const disabled = busy || !!assist || rendering || !canManage || capacityFull;
  const locked = disabled || !!preview;
  const currentSources = preview?.sourceIds.length === sources.length && preview.sourceIds.every((id, index) => sources[index]?.id === id);
  useEffect(() => {
    if (!canManage || !availableCount) return;
    const controller = new AbortController();
    fetch("/api/vehicle-evidence/video-assistant?vehicleId=" + encodeURIComponent(vehicleId), { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (response.ok && !controller.signal.aborted) setAi(await response.json());
      }).catch(() => undefined);
    return () => controller.abort();
  }, [vehicleId, canManage, availableCount]);
  function applyScript(value: string) {
    setScript(value);
    if (aiNarration) { setNarration(undefined); setAiNarration(false); }
  }
  function selectDraftPhotos() {
    const suggested = videoDraftSelection(available, seconds);
    setAutoOrder(suggested.map(photo => photo.id));
    setExcluded(available.filter(photo => !suggested.some(item => item.id === photo.id)).map(photo => photo.id));
  }
  async function assistVideo(action: "local" | "draft" | "narration") {
    if (locked || assistantAbort.current) return;
    const controller = new AbortController();
    assistantAbort.current = controller;
    setAssist(action === "narration" ? "Generating AI narration…" : "Preparing draft…"); setError("");
    try {
      const path = "/api/vehicle-evidence/video-assistant";
      if (action === "local") {
        const response = await fetch(path + "?vehicleId=" + encodeURIComponent(vehicleId), { signal: controller.signal, cache: "no-store" });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Draft unavailable.");
        if (controller.signal.aborted) return;
        setAi(result); applyScript(result.drafts[0]); selectDraftPhotos();
      } else {
        const response = await fetch(path, { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vehicleId, action, ...(action === "narration" ? { script, voice } : {}) }) });
        if (!response.ok) throw new Error((await response.json()).error || "AI unavailable.");
        if (action === "draft") {
          const result = await response.json();
          if (!controller.signal.aborted) { applyScript(result.script); selectDraftPhotos(); }
        } else {
          const blob = await response.blob();
          if (!controller.signal.aborted) { setNarration(new File([blob], "TMS-AI-narration.mp3", { type: "audio/mpeg" })); setAiNarration(true); }
        }
      }
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Video assistant unavailable.");
    } finally {
      assistantAbort.current = null;
      if (mounted.current) setAssist("");
    }
  }
  function discard() {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null; setPreview(undefined); setSent(false); setError("");
  }
  async function generate() {
    if (renderAbort.current || disabled || !sources.length) return;
    const controller = new AbortController();
    renderAbort.current = controller;
    discard(); setProgress("Preparing media…");
    try {
      const file = await renderVehicleMontage({ photos: sources, title, format, seconds, script, narration, aiNarration }, controller.signal, value => { if (mounted.current) setProgress(value); });
      if (!mounted.current || controller.signal.aborted) return;
      const href = URL.createObjectURL(file);
      previewUrl.current = href;
      setPreview({ file, href, sourceIds: sources.map(photo => photo.id) });
    } catch (cause) {
      if (mounted.current) setError(controller.signal.aborted ? "Video creation cancelled." : cause instanceof Error ? cause.message : "Unable to create video.");
    } finally {
      renderAbort.current = null;
      if (mounted.current) setProgress("");
    }
  }

  return <section className={styles.tool} aria-label="Create vehicle video">
    <div className={styles.actions}>
      <button type="button" onClick={onCapture} disabled={disabled}><Camera size={15}/>Record walkaround</button>
      <button type="button" onClick={onUpload} disabled={disabled}><Upload size={15}/>Upload video</button>
    </div>
    <div className={styles.actions}>
      <button type="button" disabled={locked || !available.length} onClick={() => void assistVideo("local")}>Prepare draft</button>
      {ai?.enabled && <button type="button" disabled={locked || !available.length} onClick={() => void assistVideo("draft")}>AI draft</button>}
      {assist && <span role="status">{assist}</span>}
    </div>
    <div className={styles.fields}>
      <label>Format<select value={format} disabled={locked} onChange={event => setFormat(event.target.value === "vertical" ? "vertical" : "landscape")}><option value="landscape">Website / YouTube (16:9)</option><option value="vertical">Social reels (9:16)</option></select></label>
      <label>Duration<select value={seconds} disabled={locked} onChange={event => setSeconds(Number(event.target.value))}><option value={30}>30 seconds</option><option value={45}>45 seconds</option><option value={60}>60 seconds</option></select></label>
      <label className={styles.narration}>Narration (optional)<input type="file" accept="audio/*" disabled={locked} onChange={event => { setNarration(event.target.files?.[0]); setAiNarration(false); }}/></label>
    </div>
    <details className={styles.selection}><summary>Choose photos ({picked.length} selected)</summary><div className={styles.actions}><button type="button" disabled={locked} onClick={() => { setExcluded([]); setAutoOrder([]); }}>Select all</button><button type="button" disabled={locked} onClick={() => setExcluded(available.map(photo => photo.id))}>Clear selection</button></div><div className={styles.photoList}>{available.map(photo => <label key={photo.id}><input type="checkbox" disabled={locked} checked={!excluded.includes(photo.id)} onChange={event => setExcluded(current => event.target.checked ? current.filter(id => id !== photo.id) : [...current, photo.id])}/><span title={photo.name}>{photo.name}</span></label>)}</div></details>
    <label className={styles.captions}>Video captions<textarea value={script} maxLength={540} rows={2} disabled={locked} onChange={event => applyScript(event.target.value)} placeholder="One caption per line"/></label>
    {ai?.enabled ? <div className={styles.actions}>
      <label>Voice <select value={voice} disabled={locked} onChange={event => { setVoice(event.target.value); if (aiNarration) { setNarration(undefined); setAiNarration(false); } }}><option value="nova">Bright</option><option value="onyx">Deep</option><option value="alloy">Neutral</option></select></label>
      <button type="button" disabled={locked || !approvedVideoScript(ai.drafts, script)} onClick={() => void assistVideo("narration")}>Generate AI narration</button>
      {aiNarration && <span role="status">AI narration ready</span>}
      {!approvedVideoScript(ai.drafts, script) && <small>Use a prepared fact draft for AI voice.</small>}
    </div> : <p className={styles.note}>{ai ? "AI service not configured." : "AI service status unavailable."} Local draft and narration upload remain available.</p>}
    {narration && <div className={styles.actions}><span>{aiNarration ? "AI-generated voice" : narration.name}</span><button type="button" disabled={locked} onClick={() => { setNarration(undefined); setAiNarration(false); }}>Remove narration</button></div>}
    <p className={styles.note}>Uses {sources.length} of {picked.length} selected photos. Review captions and video before saving. Keep this tab open during rendering.</p>
    {!canManage ? <p className={styles.note}>Media editing permission is required.</p> : capacityFull ? <p className={styles.note}>Video gallery is full. Remove an advertising video before adding another.</p> : null}
    {error ? <p role="alert" className={styles.error}>{error}</p> : null}
    {progress ? <div className={styles.actions}><span role="status">{progress}</span><button type="button" onClick={() => renderAbort.current?.abort()}><X size={15}/>Cancel</button></div> : null}
    {!preview && !rendering ? <button className={styles.primary} type="button" disabled={disabled || !sources.length} onClick={() => void generate()}><Film size={15}/>Create photo video</button> : null}
    {preview ? <div className={styles.preview}>
      <video controls preload="metadata" src={preview.href} aria-label="Generated vehicle video preview"/>
      <div className={styles.actions}>
        <button type="button" className={styles.primary} disabled={disabled || sent || !currentSources} onClick={() => { if (!disabled && !sent && currentSources) { onSave(preview.file); setSent(true); } }}>Save to gallery</button>
        <a className={styles.download} href={preview.href} download={preview.file.name}><Download size={15}/>Download draft</a>
        <button type="button" disabled={busy} onClick={discard}><X size={15}/>Discard preview</button>
      </div>
      {!currentSources ? <p role="status">Source photos changed. Discard and recreate the preview before saving.</p> : null}
      {sent ? <p role="status">Upload requested. See gallery upload status below.</p> : <p className={styles.note}>Preview only. Save adds it to the internal gallery for review, not publication.</p>}
    </div> : null}
  </section>;
}
