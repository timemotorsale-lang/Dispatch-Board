"use client";

import { useState } from "react";
import type { TransferPreset } from "@/lib/inventory-transfer-presets";
import styles from "./inventory-transfer-workspace.module.css";

export function InventoryTransferPresets({ kind, locationId, disabled, canSave, values, request, onApply, onBusyChange }: {
  kind: TransferPreset["kind"];
  locationId: string;
  disabled: boolean;
  canSave: boolean;
  values: object;
  request: (action: string, values: object) => Promise<Response>;
  onApply: (preset: TransferPreset) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [presets, setPresets] = useState<TransferPreset[]>();
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function run(work: () => Promise<void>) {
    setBusy(true); onBusyChange(true); setMessage(""); setError("");
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The preset could not be used."); }
    finally { setBusy(false); onBusyChange(false); }
  }
  async function load() {
    setPresets(await (await request("list-transfer-presets", { locationId, kind })).json());
  }
  return <details className={styles.band}>
    <summary>{kind === "import" ? "Saved source mappings" : "Saved export setups"}</summary>
    <p className={styles.meta}>These presets are private to your account and selected location. They save setup, not inventory or approval.</p>
    <div className={styles.toolbar}>
      <button type="button" disabled={disabled || busy || !locationId} onClick={() => void run(load)}>Load saved presets</button>
      {presets && (presets.length > 0 ? <>
        <label>Saved preset<select value={selected} disabled={disabled || busy} onChange={event => { setSelected(event.target.value); setMessage(""); setError(""); }}>
          <option value="">Choose a preset</option>
          {presets.map(preset => <option key={preset.name} value={preset.name}>{preset.name}</option>)}
        </select></label>
        <button type="button" disabled={!selected || disabled || busy} onClick={() => {
          const preset = presets.find(item => item.name === selected);
          if (!preset) return;
          setMessage(""); setError("");
          try { onApply(preset); setMessage("Preset applied. Review the preview before continuing."); }
          catch (failure) { setError(failure instanceof Error ? failure.message : "The preset cannot be applied."); }
        }}>Apply preset</button>
      </> : <span>No saved presets for this location.</span>)}
    </div>
    <div className={styles.toolbar}>
      <label>Preset name<input maxLength={60} value={name} onChange={event => setName(event.target.value)} disabled={disabled || busy} /></label>
      <button type="button" disabled={disabled || busy || !canSave || !locationId || !name.trim()} onClick={() => void run(async () => {
        const saved: TransferPreset = await (await request("save-transfer-preset", { ...values, locationId, kind, name })).json();
        await load();
        setSelected(saved.name); setMessage("Preset saved.");
      })}>Save current setup</button>
      <span className={styles.meta}>Saving the same name replaces its setup.</span>
    </div>
    {busy && <p role="status">Working on preset...</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {message && <p role="status" className={styles.success}>{message}</p>}
  </details>;
}
