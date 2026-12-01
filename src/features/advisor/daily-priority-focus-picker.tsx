"use client";

import { useState } from "react";

const endpoint = "/api/dispatch/repair-priorities";
type Item = {
  id: string;
  summary: string;
  vehicle: string;
  status: string;
  priority: number;
  ownerUserId: string | null;
  task: { status: string; assignedUser: { id: string } } | null;
  focusItemId: string | null;
};

export function DailyPriorityFocusPicker({ date, disabled, onAdded }: {
  date: string;
  disabled: boolean;
  onAdded: () => Promise<void>;
}) {
  const [items, setItems] = useState<Array<Item & { claim: boolean }> | null>(null);
  const [selected, setSelected] = useState("");
  const [mustCloseToday, setMustCloseToday] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${endpoint}?date=${encodeURIComponent(date)}`, { cache: "no-store" });
      const queue = await response.json();
      if (!response.ok) throw new Error(queue.error ?? "Could not load shared priorities.");
      if (queue.today !== date) {
        setItems([]);
        setError("Open today’s plan to choose from Daily Priorities.");
        return;
      }
      setItems((queue.rows as Item[]).flatMap((item) => {
        const owner = item.task?.assignedUser.id ?? item.ownerUserId;
        const open = item.task ? item.task.status !== "COMPLETED" : item.status !== "DONE";
        return open && !item.focusItemId && (owner === queue.viewerId || (!owner && item.status === "READY"))
          ? [{ ...item, claim: !owner }] : [];
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load shared priorities.");
    } finally { setLoading(false); }
  }

  async function add() {
    const item = items?.find(({ id }) => id === selected);
    if (!item || busy || disabled) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add_focus", id: item.id, claim: item.claim, planDate: date, mustCloseToday })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setSelected("");
      setMustCloseToday(false);
      setItems((current) => current?.filter(({ id }) => id !== item.id) ?? null);
      setMessage(result.alreadyAdded ? "Already in your focus." : "Added to your focus.");
      await onAdded();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add this priority.");
    } finally { setBusy(false); }
  }

  const item = items?.find(({ id }) => id === selected);
  return <details className="advisor-start-day-manual" onToggle={(event) => {
    if (event.currentTarget.open && !loading) void load();
  }}>
    <summary>Choose from Daily Priorities</summary>
    {loading ? <p role="status">Loading shared priorities…</p> : items?.length ? <div>
      <label>Shared priority <select value={selected} disabled={busy || disabled} onChange={(event) => setSelected(event.target.value)}>
        <option value="">Choose a work item</option>
        {items.map((row) => <option key={row.id} value={row.id}>
          {[row.vehicle, row.summary, row.claim ? "Unassigned" : "Assigned to you"].filter(Boolean).join(" · ")}
        </option>)}
      </select></label>
      {item && <small>{item.priority === 1 ? "High" : item.priority === 3 ? "Low" : "Normal"} priority</small>}
      <label><input type="checkbox" disabled={busy || disabled || !item} checked={mustCloseToday} onChange={(event) => setMustCloseToday(event.target.checked)} /> Must close today</label>
      <button type="button" disabled={busy || disabled || !item} onClick={() => void add()}>{item?.claim ? "Claim & add to my focus" : "Add to my focus"}</button>
    </div> : items && !error ? <p>No eligible shared work to add today.</p> : null}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && <button type="button" disabled={busy} onClick={() => void load()}>Refresh priorities</button>}
  </details>;
}
