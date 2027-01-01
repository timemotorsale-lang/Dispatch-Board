"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Download, Film, Upload, X } from "lucide-react";
import type { SalesMediaItem } from "@/server/vehicle-360/sales-media-domain";
import { montageSources, renderVehicleMontage } from "./vehicle-media-montage";
import styles from "./vehicle-media-video-tool.module.css";

type Props = {
  photos: SalesMediaItem[];
  title: string;
  canManage: boolean;
  capacityFull?: boolean;
  busy: boolean;
  onSave: (file: File) => void;
  onCapture: () => void;
  onUpload: () => void;
};

export function VehicleMediaVideoTool({ photos, title, canManage, capacityFull = false, busy, onSave, onCapture, onUpload }: Props) {
  const [format, setFormat] = useState<"landscape" | "vertical">("landscape");
  const [seconds, setSeconds] = useState(30);
  const [script, setScript] = useState("Explore this vehicle.\nVisit Time Motor Sales to learn more.");
  const [narration, setNarration] = useState<File | undefined>();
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
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);
  const available = photos.filter(photo => photo.href && photo.contentType.startsWith("image/"));
  const picked = available.filter(photo => !excluded.includes(photo.id));
  const sources = montageSources(picked, seconds);
  const rendering = !!progress;
  const disabled = busy || rendering || !canManage || capacityFull;
  const locked = disabled || !!preview;
  const currentSources = preview?.sourceIds.length === sources.length && preview.sourceIds.every((id, index) => sources[index]?.id === id);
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
      const file = await renderVehicleMontage({ photos: sources, title, format, seconds, script, narration }, controller.signal, value => { if (mounted.current) setProgress(value); });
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
    <div className={styles.fields}>
      <label>Format<select value={format} disabled={locked} onChange={event => setFormat(event.target.value === "vertical" ? "vertical" : "landscape")}><option value="landscape">Landscape (16:9)</option><option value="vertical">Vertical (9:16)</option></select></label>
      <label>Duration<select value={seconds} disabled={locked} onChange={event => setSeconds(Number(event.target.value))}><option value={30}>30 seconds</option><option value={45}>45 seconds</option><option value={60}>60 seconds</option></select></label>
      <label className={styles.narration}>Narration (optional)<input type="file" accept="audio/*" disabled={locked} onChange={event => setNarration(event.target.files?.[0])}/></label>
    </div>
    <details className={styles.selection}><summary>Choose photos ({picked.length} selected)</summary><div className={styles.actions}><button type="button" disabled={locked} onClick={() => setExcluded([])}>Select all</button><button type="button" disabled={locked} onClick={() => setExcluded(available.map(photo => photo.id))}>Clear selection</button></div><div className={styles.photoList}>{available.map(photo => <label key={photo.id}><input type="checkbox" disabled={locked} checked={!excluded.includes(photo.id)} onChange={event => setExcluded(current => event.target.checked ? current.filter(id => id !== photo.id) : [...current, photo.id])}/><span title={photo.name}>{photo.name}</span></label>)}</div></details>
    <label className={styles.captions}>Video captions<textarea value={script} maxLength={540} rows={2} disabled={locked} onChange={event => setScript(event.target.value)} placeholder="One caption per line"/></label>
    <p className={styles.note}>Uses {sources.length} of {picked.length} selected photos in gallery order. A staff-recorded narration file is optional; AI narration is not connected. Keep this tab open during rendering.</p>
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
