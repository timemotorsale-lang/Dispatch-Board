"use client";

import { useEffect, useRef, useState } from "react";
import { NeededPartActions } from "./needed-part-actions";
import { PartsQuoteWorkbook, type Quote } from "./parts-quote-workbook";
import { PhotoPartsAssistant } from "./photo-parts-assistant";
import type { CompactPartsEntryInput, CompactPartsEntryResult } from "./compact-parts-entry";
import styles from "./needed-parts-workspace.module.css";

type Need = { id: string; part: string; partNumber?: string; quantity: number; remaining: number; status: string; note?: string | null; version?: number };
type Draft = { id: string; part: string; quantity: string; note?: string };
const blank = (): Draft => ({ id: crypto.randomUUID(), part: "", quantity: "1" });

export function NeededPartsWorkspace({ repairOrderId, needs: initialNeeds, active, disabled, closed, onSave, onRefresh, onQuoteBusy }: {
  repairOrderId: string; needs: Need[]; active: boolean; disabled: boolean; closed: boolean;
  onSave: (entry: CompactPartsEntryInput) => Promise<CompactPartsEntryResult>; onRefresh: () => Promise<void>; onQuoteBusy: (busy: boolean) => void;
}) {
  const [data, setData] = useState<{ needs: Need[]; quotes: Quote[]; canWrite: boolean }>();
  const [loadError, setLoadError] = useState('');
  const needs = data?.needs ?? initialNeeds;
  const activeNeeds = needs.filter(need => !["CANCELLED", "RELEASED"].includes(need.status));
  const [drafts, setDrafts] = useState<Draft[]>([{ id: "initial", part: "", quantity: "1" }]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failedId, setFailedId] = useState<string | null>(null);
  const guard = useRef(false);
  const locked = disabled || closed || saving || quoteBusy || !data?.canWrite || Boolean(loadError);
  async function fetchNeeds(signal?: AbortSignal) {
    const response = await fetch(`/api/repair-parts-quotes?${new URLSearchParams({ repairOrderId })}`, { signal, cache: "no-store" });
    const result = await response.json();
    if (!response.ok || !Array.isArray(result.needs)) throw new Error(result.error ?? "Unable to load needed parts.");
    return result as { needs: Need[]; quotes: Quote[]; canWrite: boolean };
  }
  async function load() { setData(await fetchNeeds()); setLoadError(""); }
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void fetchNeeds(controller.signal).then(result => { if (!controller.signal.aborted) setData(result); }).catch(err => { if (!controller.signal.aborted) setLoadError(err.message); });
    return () => controller.abort();
    // Each workspace is keyed by repair order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repairOrderId, active]);
  function update(id: string, value: Partial<Draft>) {
    setDrafts(rows => rows.map(row => row.id === id ? { ...row, ...value } : row));
  }
  async function save() {
    if (locked || guard.current) return;
    const rows = drafts.filter(row => row.part.trim()).map(row => row.id === "initial" ? { ...row, id: crypto.randomUUID() } : row);
    if (!rows.length) return;
    const names = rows.map(row => row.part.trim().toLowerCase());
    if (new Set(names).size !== names.length || names.some(name => activeNeeds.some(need => need.part.trim().toLowerCase() === name))) { setFeedback("A matching part is already on this list. Review its quantity or source the saved need."); return; }
    setDrafts(current => current.map(row => row.id === "initial" && row.part.trim() ? rows[0] : row));
    guard.current = true;
    setSaving(true);
    setFeedback("");
    let count = 0;
    try {
      for (const row of rows) {
        const quantity = Number(row.quantity);
        if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99999) { setFeedback("Enter a valid quantity."); break; }
        const result = await onSave({ repairOrderId, requestId: row.id, part: row.part.trim(), quantity, note: row.note, purchased: false, received: false });
        if (result.status !== "saved") {
          // A possibly partially committed entry must be recovered using the existing parts recovery tools.
          setFailedId(result.retryable || result.status === "partial" ? row.id : null);
          setFeedback(`${count} saved. ${result.message}`);
          break;
        }
        count++;
        setDrafts(current => current.filter(item => item.id !== row.id));
      }
      if (count === rows.length) { setFeedback(`${count} needed part${count === 1 ? "" : "s"} saved.`); setDrafts([blank()]); }
    } finally { try { await load(); } catch (err) { setLoadError(err instanceof Error ? err.message : "Unable to reload needed parts."); } guard.current = false; setSaving(false); }
  }
  return <section className={styles.workspace} aria-label="Needed parts">
    <section className={styles.panel}>
      <h2>Add needed parts</h2>
      {loadError ? <p role="alert">{loadError} <button type="button" onClick={() => void load().catch(err => setLoadError(err.message))}>Retry</button></p> : !data ? <p role="status">Loading needed parts…</p> : !data.canWrite && !closed ? <p>Parts editing permission required.</p> : null}
      {!closed && <><form onSubmit={event => { event.preventDefault(); void save(); }}>
        <fieldset disabled={locked || Boolean(failedId)}>
          {drafts.map((row, index) => <div className={styles.draft} key={row.id}>
            <label>Part {index + 1}<input value={row.part} maxLength={200} placeholder="Part name" onChange={event => update(row.id, { part: event.target.value })} /></label>
            <label>Qty<input type="number" min="1" max="99999" step="1" value={row.quantity} onChange={event => update(row.id, { quantity: event.target.value })}/></label>
            <button type="button" aria-label={`Remove part ${index + 1}`} onClick={() => setDrafts(current => current.length === 1 ? [blank()] : current.filter(item => item.id !== row.id))}>Remove</button>
            <details className={styles.note}><summary>Note (optional)</summary><input aria-label={`Note for part ${index + 1}`} value={row.note ?? ""} maxLength={500} onChange={event => update(row.id, {note: event.target.value})} /></details>
          </div>)}
          <div className={styles.actions}><button type="button" onClick={() => setDrafts(rows => [...rows, blank()])}>+ Add part</button><button className={styles.primary} type="submit" disabled={!drafts.some(row => row.part.trim())}>{saving ? "Saving…" : "Save needed parts"}</button></div>
        </fieldset>
      </form>
      {failedId && <p role="alert">Review the unfinished entry in the recovery panel before adding it again. <button type="button" disabled={locked} onClick={() => { setDrafts(rows => rows.filter(row => row.id !== failedId)); setFailedId(null); }}>Keep remaining drafts</button></p>}
      {feedback && <p role="status">{feedback}</p>}
      <PhotoPartsAssistant repairOrderId={repairOrderId} disabled={locked || Boolean(failedId)} onAccept={parts => setDrafts(rows => [...rows.filter(row => row.part.trim()), ...parts.map(part => ({ id: crypto.randomUUID(), part: part.part, quantity: String(part.quantity), note: part.note }))])} />
      </>}
    </section>
    <section className={styles.panel}>
      <h2>Needed parts ({activeNeeds.length})</h2>
      {data && !needs.length && <p>No needed parts recorded.</p>}
      {needs.map(need => <article key={need.id} className={styles.need}>
        <div className={styles.row}><div><strong>{need.part}</strong><small>Qty {need.quantity} · {need.remaining} remaining · {need.status.replaceAll("_", " ").toLowerCase()}</small>{need.note && <small>{need.note}</small>}</div>
          <button type="button" disabled={saving || quoteBusy || Boolean(loadError) || !data} aria-expanded={expanded === need.id} onClick={() => setExpanded(expanded === need.id ? null : need.id)}>{expanded === need.id ? "Close quotes" : need.status === "CANCELLED" ? "Quote history" : "Source / quotes"}</button></div>
        <NeededPartActions repairOrderId={repairOrderId} demand={{ id:need.id, status:need.status, quantityRequired:need.quantity, quantityReserved:need.quantity - need.remaining, notes:need.note, version:need.version, part:{partNumber:need.partNumber ?? "", description:need.part} }} disabled={locked} onBusyChange={value => { setQuoteBusy(value); onQuoteBusy(value); }} onMutation={async () => { await onRefresh(); await load(); }} />
        {expanded === need.id && data && <PartsQuoteWorkbook key={need.id} repairOrderId={repairOrderId} context="" vin={null} quotes={data.quotes} canWrite={data.canWrite && !disabled && !saving && !loadError && !closed && need.status !== "CANCELLED"} closed={closed} backHref="" partsHref="" demand={{id: need.id, part: need.part, partNumber: /^PART-[0-9A-F-]{36}$/i.test(need.partNumber ?? "") ? undefined : need.partNumber, quantity: need.remaining}} onBusyChange={value => { setQuoteBusy(value); onQuoteBusy(value); }} onMutation={async () => { try { await onRefresh(); await load(); } catch (err) { setLoadError(err instanceof Error ? err.message : "Refresh failed."); throw err; } }} />}
      </article>)}
    </section>
  </section>;
}
