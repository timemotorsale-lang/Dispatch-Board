"use client";

import { useCallback, useEffect, useState } from "react";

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
type Queue = { today: string; viewerId: string; rows: Item[]; myPlan?: { pendingCount: number } };

async function readQueue(date: string, signal?: AbortSignal): Promise<Queue> {
  const response = await fetch(`${endpoint}?date=${encodeURIComponent(date)}`, { cache: "no-store", signal });
  const queue = await response.json();
  if (!response.ok) throw new Error(queue.error ?? "Could not load shared priorities.");
  return queue;
}

export function DailyPriorityFocusPicker({ date, disabled, onAdded }: {
  date: string;
  disabled: boolean;
  onAdded: () => Promise<void>;
}) {
  const [items, setItems] = useState<Array<Item & { claim: boolean }> | null>(null);
  const [selected, setSelected] = useState("");
  const [mustCloseToday, setMustCloseToday] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pendingCount, setPendingCount] = useState<number | null>(null);
  const [loadedDate, setLoadedDate] = useState("");

  const applyQueue = useCallback((queue: Queue) => {
      setLoadedDate(date);
      setError("");
      if (queue.today !== date) {
        setItems([]);
        setPendingCount(0);
        setError("Open today’s plan to choose from Daily Priorities.");
        return;
      }
      const eligible = queue.rows.flatMap((item) => {
        const owner = item.task?.assignedUser.id ?? item.ownerUserId;
        const open = item.task ? item.task.status !== "COMPLETED" : item.status !== "DONE";
        return open && !item.focusItemId && (owner === queue.viewerId || (!owner && item.status === "READY"))
          ? [{ ...item, claim: !owner }] : [];
      });
      setItems(eligible);
      setPendingCount(queue.myPlan?.pendingCount ?? eligible.filter((row) => !row.claim).length);
  }, [date]);

  async function load() {
    try { applyQueue(await readQueue(date)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not load shared priorities."); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    void readQueue(date, controller.signal)
      .then((queue) => { if (!controller.signal.aborted) applyQueue(queue); })
      .catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load shared priorities."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [date, applyQueue]);

  function refresh() {
    setLoading(true);
    void load();
  }

  async function add() {
    const item = items?.find(({ id }) => id === selected);
    if (!item || loadedDate !== date || busy || disabled) return;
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
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add this priority.");
    } finally { setBusy(false); }
  }

  async function addAssigned() {
    if (loadedDate !== date || busy || disabled) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "prepare_my_plan", planDate: date })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to add assigned priorities.");
      setSelected("");
      setMustCloseToday(false);
      setPendingCount(result.pendingCount);
      setMessage(result.warning || (result.addedCount ? "Assigned priorities added to your focus. Review them before starting your day." : "No additional assigned priorities to add."));
      await onAdded();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to add assigned priorities.");
    } finally { setBusy(false); }
  }

  const currentItems = loadedDate === date ? items : null;
  const item = currentItems?.find(({ id }) => id === selected);
  return <>
    {loadedDate === date && pendingCount !== null && pendingCount > 0 && <div className="advisor-start-day-manual">
      {pendingCount !== null && <p>{pendingCount} assigned work item{pendingCount === 1 ? "" : "s"} ready to review.</p>}
      <button type="button" disabled={busy || disabled || loading} onClick={() => void addAssigned()}>Add my assigned priorities</button>
      <small>Bring today&apos;s assigned work into your plan without creating another task.</small>
    </div>}
    <details className="advisor-start-day-manual" onToggle={(event) => {
    if (event.currentTarget.open && !loading) refresh();
  }}>
    <summary>Choose from Daily Priorities</summary>
    {loading ? <p role="status">Loading shared priorities…</p> : currentItems?.length ? <div>
      <label>Shared priority <select value={selected} disabled={busy || disabled} onChange={(event) => setSelected(event.target.value)}>
        <option value="">Choose a work item</option>
        {currentItems.map((row) => <option key={row.id} value={row.id}>
          {[row.vehicle, row.summary, row.claim ? "Unassigned" : "Assigned to you"].filter(Boolean).join(" · ")}
        </option>)}
      </select></label>
      {item && <small>{item.priority === 1 ? "High" : item.priority === 3 ? "Low" : "Normal"} priority</small>}
      <label><input type="checkbox" disabled={busy || disabled || !item} checked={mustCloseToday} onChange={(event) => setMustCloseToday(event.target.checked)} /> Must close today</label>
      <button type="button" disabled={busy || disabled || !item} onClick={() => void add()}>{item?.claim ? "Claim & add to my focus" : "Add to my focus"}</button>
    </div> : currentItems && !error ? <p>No eligible shared work to add today.</p> : null}
    {!loading && <button type="button" disabled={busy} onClick={refresh}>Refresh priorities</button>}
    </details>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
  </>;
}
