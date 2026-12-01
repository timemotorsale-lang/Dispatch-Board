"use client";

import Link from "next/link";
import { withDispatchBoardReturn } from "@/components/layout/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { dailyPriorityLimits, myStartDayHref, normalizeDailyPriorityGroup } from "@/lib/daily-priority-entry";
import styles from "./repair-priority-queue.module.css";

const endpoint = "/api/dispatch/repair-priorities";
const statuses = { READY: "Ready", IN_PROGRESS: "In progress", BLOCKED: "Blocked", DONE: "Done" };
const priorities = ["", "High", "Normal", "Low"];
const locationTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Chicago"
});

type RepairRow = {
  id: string;
  version: number;
  summary: string;
  vehicle: string;
  planDate: string;
  priority: number;
  status: keyof typeof statuses;
  nextAction: string;
  blocker: string;
  durationMinutes: number | null;
  ownerUserId: string | null;
  sourceHref: string | null;
  focusItemId: string | null;
  groupPosition: number | null;
  group: { id: string; title: string; authorId: string; author: { name: string } } | null;
  task: { id: string; status: string; dueAt: string; blockerReason: string | null; assignedUser: { id: string; name: string } } | null;
  comments: { id: string; body: string; createdAt: string; author: { name: string } }[];
  appointment: { appointmentNumber: string; bookingStatus: string; startsAt: string | null } | null;
};

type Queue = {
  date: string;
  today: string;
  viewerId: string;
  canPlan: boolean;
  canAssignTasks: boolean;
  staff: { id: string; name: string }[];
  rows: RepairRow[];
};

export function RepairPriorityQueue({ initialDate, initialToday, fixedDate, linkRow, linkAppointment, workspaceReturnTo }: {
  initialDate: string;
  initialToday: string;
  fixedDate: boolean;
  linkRow?: string;
  linkAppointment?: string;
  workspaceReturnTo?: string | null;
}) {
  const [selectedDate, setSelectedDate] = useState(fixedDate ? initialDate : "");
  const [queue, setQueue] = useState<Queue | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [carriedTo, setCarriedTo] = useState("");
  const [composer, setComposer] = useState<{ date: string; viewerId: string } | null>(null);
  const [created, setCreated] = useState<{ groupId: string; count: number } | null>(null);
  const [resolveHandoff, setResolveHandoff] = useState(Boolean(linkRow));
  const date = composer?.date || selectedDate || queue?.date || initialDate;

  useEffect(() => {
    const onRefresh = () => setRefresh((value) => value + 1);
    const timer = window.setInterval(onRefresh, 30_000);
    window.addEventListener("focus", onRefresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onRefresh);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (selectedDate) params.set("date", selectedDate);
    if (resolveHandoff && linkRow) params.set("linkRow", linkRow);
    const url = params.size ? `${endpoint}?${params}` : endpoint;
    fetch(url, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error);
        if (!controller.signal.aborted) {
          setError("");
          setQueue(payload);
          if (resolveHandoff) {
            setSelectedDate(payload.date);
          }
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setQueue(null);
          setError(reason.message);
        }
      });
    return () => controller.abort();
  }, [selectedDate, refresh, resolveHandoff, linkRow]);

  const hasHandoffRow = queue?.rows.some((row) => row.id === linkRow);
  useEffect(() => {
    if (resolveHandoff && linkRow && hasHandoffRow) {
      document.getElementById(`priority-${linkRow}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [resolveHandoff, linkRow, hasHandoffRow]);

  const grouped = new Map<string, RepairRow[]>();
  for (const row of queue?.rows ?? []) {
    if (row.group) {
      const items = grouped.get(row.group.id) ?? [];
      items.push(row);
      grouped.set(row.group.id, items);
    }
  }
  const hasCreatedGroup = created && grouped.has(created.groupId);
  useEffect(() => {
    if (created && hasCreatedGroup) document.getElementById(`daily-group-${created.groupId}`)?.focus();
  }, [created, hasCreatedGroup]);

  const refreshing = !queue || queue.date !== date;
  function renderCard(row: RepairRow, data: Queue) {
    return <RepairCard key={row.id} row={row} queue={data}
      initiallyExpanded={resolveHandoff && linkRow === row.id}
      workspaceReturnTo={workspaceReturnTo}
      proposedAppointment={linkRow === row.id ? linkAppointment : undefined}
      onSave={(carriedDate) => {
        if (carriedDate) setCarriedTo(carriedDate);
        setRefresh((value) => value + 1);
      }} />;
  }

  return (
    <section className="page-stack">
      <header>
        <h1>{date === (queue?.today ?? initialToday) ? "Today’s Daily Priorities" : "Daily Priorities"}</h1>
        <p>See what your location team has shared for this day. Unfinished priorities move to another day only when someone carries them forward.</p>
        <Link href={withDispatchBoardReturn(`/board?date=${date}`, workspaceReturnTo)}>Dispatch Board</Link>
        {" · "}
        <Link href={`/appointments?view=calendar&localDate=${date}`}>Appointment calendar</Link>
        <div className={styles.actions}>
          <button className={styles.primary} type="button" aria-expanded={Boolean(composer)}
            disabled={refreshing || date < queue.today || Boolean(composer)} onClick={() => {
              if (!queue) return;
              setCreated(null);
              setComposer({ date, viewerId: queue.viewerId });
            }}>Add priority</button>
        </div>
      </header>
      <div>
        <label>Plan date <input type="date" value={date} disabled={Boolean(composer)} onChange={(event) => {
          if (event.target.value) {
            setSelectedDate(event.target.value);
            setResolveHandoff(false);
            setCarriedTo("");
          }
        }} /></label>
        {" "}
        <button disabled={Boolean(composer)} onClick={() => {
          setSelectedDate("");
          setResolveHandoff(false);
          setCarriedTo("");
          setRefresh((value) => value + 1);
        }} type="button">Today</button>
        {" "}
        <button onClick={() => setRefresh((value) => value + 1)} type="button">Refresh</button>
      </div>
      {composer && <DailyPriorityComposer date={composer.date} viewerId={composer.viewerId}
        today={queue?.today ?? initialToday}
        onMoveToToday={(today) => setComposer({ ...composer, date: today })}
        onCancel={() => setComposer(null)}
        onCreated={(result) => {
          setComposer(null);
          setCreated(result);
          setSelectedDate(result.date);
          setResolveHandoff(false);
          setCarriedTo("");
          setRefresh((value) => value + 1);
        }} />}
      {created && <p role="status">Priority posted with {created.count} {created.count === 1 ? "work item" : "work items"} for your team.</p>}
      {carriedTo && <p role="status">Priority carried forward. <Link href={withDispatchBoardReturn(`/board/repair-priorities?date=${carriedTo}`, workspaceReturnTo)}>Open {carriedTo}</Link></p>}
      {error ? <p role="alert">{error}</p> : !queue || queue.date !== date ? <p>Loading Daily Priorities…</p> :
        queue.rows.length ? queue.rows.map((row) => {
          if (!row.group) return renderCard(row, queue);
          const items = grouped.get(row.group.id);
          if (!items || items[0]?.id !== row.id) return null;
          const done = items.filter((item) => item.task ? item.task.status === "COMPLETED" : item.status === "DONE").length;
          return <section key={row.group.id} className={styles.group} aria-labelledby={`daily-group-${row.group.id}`}>
            <header>
              <h2 id={`daily-group-${row.group.id}`} tabIndex={-1}>{row.group.title}</h2>
              <p>Posted by {row.group.author.name} · {done} of {items.length} done</p>
            </header>
            {[...items].sort((a, b) => (a.groupPosition ?? 0) - (b.groupPosition ?? 0)).map((item) => renderCard(item, queue))}
          </section>;
        }) : <p>No priorities have been published for this date.</p>}
    </section>
  );
}

function DailyPriorityComposer({ date, today, viewerId, onMoveToToday, onCancel, onCreated }: {
  date: string;
  today: string;
  viewerId: string;
  onMoveToToday: (date: string) => void;
  onCancel: () => void;
  onCreated: (result: { groupId: string; date: string; count: number }) => void;
}) {
  const [rows, setRows] = useState([0]);
  const [nextRow, setNextRow] = useState(1);
  const pendingRequests = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState("");

  async function post(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const entry = normalizeDailyPriorityGroup({
        title: form.get("title"),
        items: rows.map((id) => ({ vehicle: form.get(`vehicle-${id}`), summary: form.get(`summary-${id}`) }))
      });
      // Keep only the request ID and a digest while a publish is unacknowledged.
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([date, entry]))));
      const storageKey = `daily-priority-post:${viewerId}:${Array.from(digest, (part) => part.toString(16).padStart(2, "0")).join("")}`;
      let key = pendingRequests.current.get(storageKey);
      try { key ??= sessionStorage.getItem(storageKey) ?? undefined; } catch { /* Storage may be unavailable. */ }
      key ??= crypto.randomUUID();
      pendingRequests.current.set(storageKey, key);
      try { sessionStorage.setItem(storageKey, key); } catch { /* Keep retry identity in memory for this form. */ }
      setUnconfirmed(true);
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...entry, action: "create_group", requestId: key, planDate: date })
      });
      const result = await response.json().catch(() => null);
      // An access denial does not say whether the original submission succeeded.
      if (result && response.status === 400) setUnconfirmed(false);
      if (!response.ok || !result) throw new Error(result?.error ?? "Could not post this priority. Try again.");
      pendingRequests.current.delete(storageKey);
      try { sessionStorage.removeItem(storageKey); } catch { /* Posting already succeeded. */ }
      onCreated(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not post this priority.");
    } finally {
      setBusy(false);
    }
  }

  return <form className={styles.editor} aria-labelledby="new-daily-priority" onSubmit={post}>
    <h2 id="new-daily-priority">Add a team priority</h2>
    <p>Posting for {date}. Each work item starts unassigned so someone on your team can claim it.</p>
    {date < today && !unconfirmed && <div className={styles.actions}>
      <p>This plan date has passed. Move the draft to today to post new work.</p>
      <button type="button" disabled={busy} onClick={() => { setError(""); onMoveToToday(today); }}>Move draft to today</button>
    </div>}
    <fieldset className={styles.entryFields} disabled={busy}>
      <label>Priority name <input name="title" readOnly={unconfirmed} required maxLength={dailyPriorityLimits.title} placeholder="e.g. Repairs to get moving" /></label>
      {rows.map((id, index) => <fieldset key={id} className={styles.workItem}>
        <legend>Work item {index + 1}</legend>
        <label>Vehicle (optional) <input name={`vehicle-${id}`} readOnly={unconfirmed} maxLength={dailyPriorityLimits.vehicle} placeholder="e.g. 2022 Toyota Camry" /></label>
        <label>Work to do <input name={`summary-${id}`} readOnly={unconfirmed} required maxLength={dailyPriorityLimits.summary} placeholder="e.g. Replace engine" /></label>
        {rows.length > 1 && <button type="button" disabled={unconfirmed} aria-label={`Remove work item ${index + 1}`} onClick={() => setRows(rows.filter((key) => key !== id))}>Remove</button>}
      </fieldset>)}
      <div className={styles.actions}>
        <button type="button" disabled={unconfirmed || rows.length >= dailyPriorityLimits.items} onClick={() => {
          setRows([...rows, nextRow]);
          setNextRow(nextRow + 1);
        }}>Add work item</button>
        <button className={styles.primary} type="submit">{unconfirmed && !busy ? "Retry same post" : "Post priority"}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
    {busy && <p role="status">Posting priority…</p>}
    {error && <p role="alert">{error}</p>}
  </form>;
}

function RepairCard({ row, queue, initiallyExpanded, proposedAppointment, onSave, workspaceReturnTo }: {
  row: RepairRow;
  queue: Queue;
  initiallyExpanded: boolean;
  proposedAppointment?: string;
  workspaceReturnTo?: string | null;
  onSave: (carriedDate?: string) => void;
}) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ message: "", error: false });
  const [editor, setEditor] = useState<"comment" | "follow_up" | "blocked" | null>(null);
  const [commentRequestId, setCommentRequestId] = useState("");
  const owner = row.task?.assignedUser ?? queue.staff.find((staff) => staff.id === row.ownerUserId);
  const ownerId = row.task?.assignedUser.id ?? row.ownerUserId;
  const mine = queue.viewerId === ownerId;
  const canEdit = queue.canPlan || mine;
  const open = row.task ? row.task.status !== "COMPLETED" : row.status !== "DONE";
  const canClaim = open && row.planDate === queue.today && row.status === "READY" && !ownerId;
  const canFollowUp = open && !row.task && canEdit && (!ownerId || mine || queue.canAssignTasks);
  const canCarry = open && (canEdit || Boolean(row.sourceHref) || row.group?.authorId === queue.viewerId);
  const taskStatus = row.task?.status;
  const statusLabel = taskStatus === "COMPLETED" ? "Done" : taskStatus === "NOT_STARTED" ? "Follow-up open"
    : taskStatus ? taskStatus.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : statuses[row.status];
  const needsAttention = taskStatus ? ["BLOCKED", "WAITING_ON_PARTS", "WAITING_ON_APPROVAL"].includes(taskStatus) : row.status === "BLOCKED";
  const blocker = row.task ? (needsAttention ? row.task.blockerReason : "") : row.status === "BLOCKED" ? row.blocker : "";
  const followingDay = new Date(`${row.planDate}T00:00:00Z`);
  followingDay.setUTCDate(followingDay.getUTCDate() + 1);
  const nextDate = followingDay.toISOString().slice(0, 10);
  const firstCarryDate = nextDate > queue.today ? nextDate : queue.today;
  const returnTo = withDispatchBoardReturn(`/board/repair-priorities?${new URLSearchParams({ date: queue.date, linkRow: row.id })}`, workspaceReturnTo);
  const schedule = new URLSearchParams({
    action: "new", purpose: "repair", localDate: queue.date,
    vehicleReference: row.vehicle, reason: row.summary.slice(0, 500), returnTo
  });
  if (row.durationMinutes) schedule.set("durationMinutes", String(row.durationMinutes));
  if (row.task) schedule.set("sourceTask", row.task.id);
  const activeAppointment = row.appointment && row.appointment.bookingStatus !== "CANCELLED";
  const detailsId = `priority-details-${row.id}`;
  const Heading = row.group ? "h3" : "h2";

  async function send(action: "save" | "claim" | "carry" | "comment" | "follow_up" | "progress" | "add_focus", details: object = {}) {
    setBusy(true);
    setNotice({ message: "", error: false });
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...details, action, id: row.id, version: row.version
        })
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        if (response.status === 409) onSave();
        throw new Error(payload?.error ?? "Could not update this priority.");
      }
      setEditor(null);
      setNotice({ message: {
        save: "Priority updated.", claim: "Priority assigned to you.", carry: "Priority moved.",
        comment: "Comment posted.", follow_up: "Follow-up task linked.", progress: "Progress saved.",
        add_focus: payload.alreadyAdded ? "Already in your focus." : "Added to your focus."
      }[action], error: false });
      onSave(action === "carry" ? payload.date : undefined);
    } catch (error) {
      setNotice({ message: error instanceof Error ? error.message : "Could not update this priority.", error: true });
    } finally {
      setBusy(false);
    }
  }

  function submitInline(event: FormEvent<HTMLFormElement>, action: "comment" | "follow_up" | "progress", extras: object = {}) {
    event.preventDefault();
    void send(action, { ...Object.fromEntries(new FormData(event.currentTarget)), ...extras });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const duration = form.get("durationMinutes");
    void send("save", {
      ...Object.fromEntries(form), priority: Number(form.get("priority")),
      durationMinutes: duration ? Number(duration) : null
    });
  }

  return (
    <article id={`priority-${row.id}`} className={`panel-card ${styles.card}`}>
      <header>
        <Heading><button type="button" className={styles.cardToggle} aria-expanded={expanded}
          aria-controls={detailsId} onClick={() => setExpanded((value) => !value)}>
          <span>{row.vehicle ? `${row.vehicle} · ` : ""}{row.summary}</span>
          <svg aria-hidden="true" className={styles.cardChevron} width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button></Heading>
        <p className={styles.meta}><span className={styles.badge} data-tone={!open ? "done" : needsAttention ? "blocked" : "open"}>{statusLabel}</span>
          <span>{mine ? `Assigned to you · ${owner?.name ?? "You"}` : owner?.name ?? (ownerId ? "Inactive owner" : "Unassigned")}</span>
          <span>{priorities[row.priority]} priority{row.durationMinutes ? ` · ${row.durationMinutes} min` : ""}</span></p>
      </header>
      <div id={detailsId} className={styles.cardDetails} hidden={!expanded}>
        {row.nextAction && <p><strong>Next action</strong> · {row.nextAction}</p>}
        {blocker && <p><strong>Blocker</strong> · {blocker}</p>}
        {row.task && <p>Follow-up due {locationTime.format(new Date(row.task.dueAt))}</p>}
        {row.appointment ? (
          <p><Link href={`/appointments?view=board&appointment=${encodeURIComponent(row.appointment.appointmentNumber)}`}>{row.appointment.appointmentNumber}</Link>
            {" · "}{row.appointment.bookingStatus.toLowerCase()}
            {row.appointment.startsAt && ` · ${locationTime.format(new Date(row.appointment.startsAt))}`}
          </p>
        ) : null}
      <div className={styles.actions} aria-label="Priority actions">
        {canClaim && <button className={styles.primary} disabled={busy} onClick={() => void send("claim")} type="button">Claim priority</button>}
        {row.focusItemId ? <Link href={myStartDayHref}>Open in my focus</Link> :
          (canClaim || open && mine && row.planDate === queue.today) &&
          <button disabled={busy} type="button" onClick={() => void send("add_focus", { claim: canClaim, mustCloseToday: false, planDate: row.planDate })}>
            {canClaim ? "Claim & add to my focus" : "Add to my focus"}
          </button>}
        {row.task && <Link className={styles.primary} href={`/tasks/${encodeURIComponent(row.task.id)}`}>Open task</Link>}
        {!row.task && open && canEdit && <button className={styles.primary} disabled={busy} onClick={() => void send("progress", { status: "DONE" })} type="button">Mark done</button>}
        <button disabled={busy} type="button" aria-expanded={editor === "comment"} onClick={() => {
          if (editor === "comment") { setEditor(null); return; }
          setCommentRequestId(window.crypto.randomUUID());
          setEditor("comment");
        }}>Add comment</button>
        {canFollowUp && <button disabled={busy} type="button" aria-expanded={editor === "follow_up"} onClick={() => setEditor(editor === "follow_up" ? null : "follow_up")}>Create follow-up task</button>}
        {!row.task && open && canEdit && <button disabled={busy} type="button" aria-expanded={editor === "blocked"} onClick={() => setEditor(editor === "blocked" ? null : "blocked")}>{row.status === "BLOCKED" ? "Update blocker" : "Blocked"}</button>}
      </div>
      {editor === "comment" && <form className={styles.editor} onSubmit={(event) => submitInline(event, "comment", { requestId: commentRequestId })}>
        <label>Comment <textarea name="comment" rows={2} maxLength={1000} required /></label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy} type="submit">Post comment</button><button disabled={busy} type="button" onClick={() => setEditor(null)}>Cancel</button></div>
      </form>}
      {editor === "follow_up" && canFollowUp && <form className={styles.editor} onSubmit={(event) => submitInline(event, "follow_up")}>
        <label>Task title <input name="title" defaultValue={row.summary.slice(0, 250)} maxLength={250} required /></label>
        <p>Assigned to {mine || !ownerId ? "you" : owner?.name ?? "the current owner"}</p>
        <label>Due date <input name="dueDate" type="date" min={queue.today} defaultValue={row.planDate >= queue.today ? row.planDate : queue.today} required /></label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy} type="submit">Create task</button><button disabled={busy} type="button" onClick={() => setEditor(null)}>Cancel</button></div>
      </form>}
      {editor === "blocked" && !row.task && open && canEdit && <form className={styles.editor} onSubmit={(event) => submitInline(event, "progress", { status: "BLOCKED" })}>
        <label>What’s blocking this? <input name="blocker" defaultValue={row.blocker} maxLength={500} required /></label>
        <label>What needs to happen next? <input name="nextAction" defaultValue={row.nextAction} maxLength={500} required /></label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy} type="submit">Save blocker</button><button disabled={busy} type="button" onClick={() => setEditor(null)}>Cancel</button></div>
      </form>}
      {row.comments.length > 0 && <section className={styles.comments} aria-label="Priority comments">
        <PriorityComment comment={row.comments[0]} />
        {row.comments.length > 1 && <details><summary>Earlier comments ({row.comments.length - 1})</summary>
          {row.comments.slice(1).map((comment) => <PriorityComment key={comment.id} comment={comment} />)}
        </details>}
      </section>}
      {(canCarry || row.sourceHref || queue.canPlan || (canEdit && !row.task)) && <div className={styles.more}>
      {row.sourceHref && <p><Link href={row.sourceHref}>Open originating checklist item</Link></p>}
      {!row.task && canEdit && <div className={styles.actions}>
        {!open && <button disabled={busy} type="button" onClick={() => void send("progress", { status: "READY" })}>Reopen priority</button>}
        {open && row.status !== "IN_PROGRESS" && <button disabled={busy} type="button" onClick={() => void send("progress", { status: "IN_PROGRESS" })}>Mark in progress</button>}
      </div>}
      {canCarry && <details>
        <summary>Carry forward</summary>
        <form onSubmit={(event) => {
          event.preventDefault();
          void send("carry", { planDate: new FormData(event.currentTarget).get("planDate") });
        }}>
          <label>New plan date <input type="date" name="planDate" defaultValue={firstCarryDate} min={firstCarryDate} required /></label>
          <button disabled={busy} type="submit">Move priority</button>
        </form>
      </details>}
      {queue.canPlan && row.status === "READY" && !activeAppointment && open &&
        <Link href={`/appointments?${schedule}`}>Plan appointment</Link>}
      {(queue.canPlan || (canEdit && !row.task)) && (
        <details open={proposedAppointment && proposedAppointment !== row.appointment?.appointmentNumber ? true : undefined}>
          <summary>{queue.canPlan ? "Edit plan or link work" : "Update progress"}</summary>
          <form key={row.version} className="page-stack" onSubmit={save}>
            <fieldset className="repair-priority-fields" disabled={busy}>
              {queue.canPlan && <>
                <label>Priority summary <textarea name="summary" defaultValue={row.summary} maxLength={5000} required /></label>
                <label>Vehicle <input name="vehicle" defaultValue={row.vehicle} maxLength={250} /></label>
                <label>Priority <select name="priority" defaultValue={row.priority}>
                  {priorities.slice(1).map((priority, index) => <option key={priority} value={index + 1}>{priority}</option>)}
                </select></label>
                {!row.task && <label>Owner <select name="ownerUserId" defaultValue={row.ownerUserId ?? ""}>
                  <option value="">Unassigned</option>
                  {row.ownerUserId && !owner && <option value={row.ownerUserId}>Inactive owner</option>}
                  {queue.staff.map((staff) => <option key={staff.id} value={staff.id}>{staff.name}</option>)}
                </select></label>}
                <label>Estimated minutes <input name="durationMinutes" type="number" min={5} max={1440} defaultValue={row.durationMinutes ?? ""} /></label>
                {!row.task && <label>Existing task ID <input name="taskId" maxLength={120} /></label>}
                <label>Appointment number <input name="appointmentNumber" defaultValue={proposedAppointment ?? row.appointment?.appointmentNumber ?? ""} maxLength={120} /></label>
              </>}
              {row.task ? <input type="hidden" name="status" value={row.status} /> :
                <label>Status <select name="status" defaultValue={row.status}>
                  {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>}
              <label>Next action <input name="nextAction" defaultValue={row.nextAction} maxLength={500} /></label>
              {row.task ? <input type="hidden" name="blocker" value={row.blocker} /> : <label>Blocker <input name="blocker" defaultValue={row.blocker} maxLength={500} /></label>}
            </fieldset>
            <button disabled={busy} type="submit">{busy ? "Saving…" : "Save priority"}</button>
          </form>
        </details>
      )}
      </div>}
      {notice.message && <p role={notice.error ? "alert" : "status"}>{notice.message}</p>}
      </div>
    </article>
  );
}

function PriorityComment({ comment }: { comment: RepairRow["comments"][number] }) {
  return <div className={styles.comment}>
    <small><strong>{comment.author.name}</strong> · <time dateTime={comment.createdAt}>{locationTime.format(new Date(comment.createdAt))}</time></small>
    <p>{comment.body}</p>
  </div>;
}
