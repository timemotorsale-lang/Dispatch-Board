"use client";
import { useEffect, useState } from "react";
import type { ReconBoardQuery } from "@/server/tms-recon/projection";
import { readSavedViews, saveReconView, type BoardView, type SavedReconView } from "./board-preferences";
import styles from "./recon-board.module.css";

export function SavedViews({ storageKey, query, view, apply }: { storageKey: string; query: ReconBoardQuery; view: BoardView; apply: (view: SavedReconView) => void }) {
  const [views, setViews] = useState<SavedReconView[]>([]);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try { setViews(readSavedViews(localStorage.getItem(storageKey))); }
      catch { setNotice("Browser storage is unavailable."); }
    });
    return () => cancelAnimationFrame(frame);
  }, [storageKey]);
  function persist(next: SavedReconView[]) {
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setViews(next); setNotice(""); return true; }
    catch { setNotice("Could not save browser preferences."); return false; }
  }
  return <details className={styles.savedViews} data-testid="recon-saved-views"><summary>Saved views</summary>
    <div className={styles.actions}>
      <label>Saved view<select aria-label="Saved view" value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Choose a view</option>{views.map(item=><option key={item.name}>{item.name}</option>)}</select></label>
      <button className={styles.button} type="button" disabled={!selected} onClick={()=>{const item=views.find(v=>v.name===selected);if(item)apply(item);}}>Apply view</button>
      <button className={styles.button} type="button" disabled={!selected} onClick={()=>{if(persist(views.filter(v=>v.name!==selected)))setSelected("");}}>Remove view</button>
      <label>View name<input aria-label="View name" maxLength={40} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Parts waiting"/></label>
      <button className={styles.button} type="button" disabled={!name.trim()} onClick={()=>{try{const next=saveReconView(views,name,query,view);if(persist(next)){setSelected(name.trim());setName("");setNotice("View saved.");}}catch(e){setNotice(e instanceof Error?e.message:"Could not save view.");}}}>Save current filters</button>
    </div>
    <div className={styles.meta}>Saved on this browser for your account. Search text is excluded; use operational names, not customer details or VINs.</div>{notice&&<div role="status">{notice}</div>}
  </details>;
}
