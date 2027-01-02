"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { Camera, Trash2, Upload, X } from "lucide-react";
import { SALES_PHOTO_MAX_BYTES } from "@/server/vehicle-360/sales-media-domain";
import { salesShotGroups } from "@/lib/sales-media-studio";
import styles from "./vehicle-sales-media-workspace.module.css";

type DraftPhoto = { file: File; url: string };
export function VehicleMediaBatchCapture({ remaining, canManage, busy, onSave, onClose }: {
  remaining: number; canManage: boolean; busy: boolean; onSave: (files: File[]) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), video = useRef<HTMLVideoElement>(null);
  const album = useRef<HTMLInputElement>(null), native = useRef<HTMLInputElement>(null);
  const stream = useRef<MediaStream | null>(null), urls = useRef(new Set<string>());
  const alive = useRef(false), starting = useRef(false), capturing = useRef(false);
  const [drafts, setDrafts] = useState<DraftPhoto[]>([]), [camera, setCamera] = useState(false), [ready, setReady] = useState(false), [working, setWorking] = useState(false), [error, setError] = useState("");
  const draftRef = useRef<DraftPhoto[]>([]);
  const allowed = canManage && !busy;
  function stopStream() { stream.current?.getTracks().forEach(track => track.stop()); stream.current = null; }
  useEffect(() => {
    alive.current = true;
    if (!dialog.current?.open) dialog.current?.showModal();
    const stopWhenHidden = () => { if (document.hidden) { stopStream(); setCamera(false); setReady(false); } };
    document.addEventListener("visibilitychange", stopWhenHidden);
    const previews = urls.current;
    return () => { alive.current = false; stopStream(); previews.forEach(url => URL.revokeObjectURL(url)); previews.clear(); document.removeEventListener("visibilitychange", stopWhenHidden); };
  }, []);
  useEffect(() => {
    if (!canManage) { stopStream(); }
  }, [canManage]);
  async function startCamera() {
    if (!allowed || starting.current || camera || draftRef.current.length >= remaining) return;
    if (!navigator.mediaDevices?.getUserMedia) { setError("Live camera unavailable. Use phone camera or choose photos."); return; }
    starting.current = true; setWorking(true); setError("");
    try {
      const next = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      if (!alive.current || document.hidden) { next.getTracks().forEach(track => track.stop()); return; }
      stream.current = next; setCamera(true); setReady(false);
      if (video.current) { video.current.srcObject = next; await video.current.play(); }
    } catch { stopStream(); if (alive.current) { setCamera(false); setError("Camera could not open. Allow camera access or choose photos."); } }
    finally { starting.current = false; if (alive.current) setWorking(false); }
  }
  function add(files: File[]) {
    if (!allowed || !files.length) return;
    if (files.some(file => !["image/jpeg","image/png","image/webp"].includes(file.type) || !file.size || file.size > SALES_PHOTO_MAX_BYTES)) { setError("Choose JPEG, PNG or WebP photos up to 10 MB each."); return; }
    if (draftRef.current.length + files.length > remaining) { setError(`Only ${remaining - draftRef.current.length} more photos fit in this batch.`); return; }
    const newDrafts = files.map(file => { const url = URL.createObjectURL(file); urls.current.add(url); return { file, url }; });
    draftRef.current = [...draftRef.current, ...newDrafts]; setDrafts(draftRef.current); setError("");
  }
  async function takePhoto() {
    const frame = video.current;
    if (!allowed || !ready || !stream.current || !frame?.videoWidth || capturing.current || draftRef.current.length >= remaining) return;
    capturing.current = true; setWorking(true);
    try {
      const canvas = document.createElement("canvas"), scale = Math.min(1, 2560 / Math.max(frame.videoWidth, frame.videoHeight));
      canvas.width = Math.round(frame.videoWidth * scale); canvas.height = Math.round(frame.videoHeight * scale);
      const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("Could not capture a photo.");
      ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Photo capture failed.")), "image/jpeg", .9));
      if (alive.current) add([new File([blob], `vehicle-photo-${crypto.randomUUID()}.jpg`, { type: "image/jpeg" })]);
    } catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : "Photo capture failed."); }
    finally { capturing.current = false; if (alive.current) setWorking(false); }
  }
  function remove(index: number) {
    const item = draftRef.current[index]; if (!item) return;
    URL.revokeObjectURL(item.url); urls.current.delete(item.url);
    draftRef.current = draftRef.current.filter((_, i) => i !== index); setDrafts(draftRef.current); setError("");
  }
  function requestClose() {
    if (draftRef.current.length && !window.confirm("Discard the unsaved photo batch?")) return;
    stopStream(); onClose();
  }
  return <dialog ref={dialog} className={styles.dialog} onCancel={event => { event.preventDefault(); requestClose(); }} aria-label="Batch photo capture">
    <header><strong>Capture photos</strong><button type="button" aria-label="Close photo capture" onClick={requestClose}><X size={18}/></button></header>
    <div className={styles.captureActions}>
      {!camera ? <button type="button" disabled={!allowed || working || drafts.length >= remaining} onClick={() => void startCamera()}><Camera size={16}/>Start camera</button> : <><button type="button" disabled={!allowed || !ready || working || drafts.length >= remaining} onClick={() => void takePhoto()}><Camera size={16}/>Take photo</button><button type="button" onClick={() => { stopStream(); setCamera(false); setReady(false); }}>Stop camera</button></>}
      <button type="button" disabled={!allowed || working || drafts.length >= remaining} onClick={() => album.current?.click()}><Upload size={16}/>Choose photos</button>
      <button type="button" disabled={!allowed || working || drafts.length >= remaining} onClick={() => native.current?.click()}>Phone camera</button>
      <input ref={album} type="file" hidden multiple accept="image/jpeg,image/png,image/webp" onChange={event => { add(Array.from(event.target.files ?? [])); event.target.value = ""; }}/>
      <input ref={native} type="file" hidden accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event => { add(Array.from(event.target.files ?? [])); event.target.value = ""; }}/>
    </div>
    <video ref={video} autoPlay muted playsInline hidden={!camera || !canManage} onLoadedData={() => setReady(true)} aria-label="Live camera preview"/>
    <p role="status">{drafts.length} photos in batch · {Math.max(0, remaining - drafts.length)} slots available</p>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div className={styles.captureGrid}>{drafts.map((draft, index) => <div key={draft.url}><Image src={draft.url} alt={`Captured photo ${index + 1}`} width={160} height={120} unoptimized/><button type="button" aria-label={`Remove photo ${index + 1}`} onClick={() => remove(index)}><Trash2 size={14}/></button></div>)}</div>
    <details><summary>Optional shot guide</summary>{salesShotGroups.map(group => <p key={group.label}><strong>{group.label}:</strong> {group.shots.map(shot => shot.label).join(", ")}</p>)}</details>
    <footer><button type="button" onClick={requestClose}>Cancel</button><button type="button" disabled={!allowed || working || !drafts.length || drafts.length > remaining} onClick={() => { stopStream(); onSave(draftRef.current.map(item => item.file)); onClose(); }}>Save {drafts.length || ""} photos</button></footer>
  </dialog>;
}
