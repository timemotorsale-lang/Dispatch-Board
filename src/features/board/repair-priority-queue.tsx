"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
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

export function RepairPriorityQueue({ initialDate, initialToday, fixedDate, linkRow, linkAppointment }: {
  initialDate: string;
  initialToday: string;
  fixedDate: boolean;
  linkRow?: string;
  linkAppointment?: string;
}) {
  const [selectedDate, setSelectedDate] = useState(fixedDate ? initialDate : "");
  const [queue, setQueue] = useState<Queue | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [carriedTo, setCarriedTo] = useState("");
  const [resolveHandoff, setResolveHandoff] = useState(Boolean(linkRow));
  const date = selectedDate || queue?.date || initialDate;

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

  return (
    <section className="page-stack">
      <header>
        <h1>{date === (queue?.today ?? initialToday) ? "Today’s Daily Priorities" : "Daily Priorities"}</h1>
        <p>See what your location team has shared for this day. Unfinished priorities move to another day only when someone carries them forward.</p>
        <Link href={`/board?date=${date}`}>Dispatch Board</Link>
        {" · "}
        <Link href={`/appointments?view=calendar&localDate=${date}`}>Appointment calendar</Link>
      </header>
      <div>
        <label>Plan date <input type="date" value={date} onChange={(event) => {
          if (event.target.value) {
            setSelectedDate(event.target.value);
            setResolveHandoff(false);
            setCarriedTo("");
          }
        }} /></label>
        {" "}
        <button onClick={() => {
          setSelectedDate("");
          setResolveHandoff(false);
          setCarriedTo("");
          setRefresh((value) => value + 1);
        }} type="button">Today</button>
        {" "}
        <button onClick={() => setRefresh((value) => value + 1)} type="button">Refresh</button>
      </div>
      {carriedTo && <p role="status">Priority carried forward. <Link href={`/board/repair-priorities?date=${carriedTo}`}>Open {carriedTo}</Link></p>}
      {error ? <p role="alert">{error}</p> : !queue || queue.date !== date ? <p>Loading Daily Priorities…</p> :
        queue.rows.length ? queue.rows.map((row) => (
          <RepairCard
            key={row.id}
            row={row}
            queue={queue}
            proposedAppointment={linkRow === row.id ? linkAppointment : undefined}
            onSave={(carriedDate) => {
              if (carriedDate) setCarriedTo(carriedDate);
              setRefresh((value) => value + 1);
            }}
          />
        )) : <p>No priorities have been published for this date.</p>}
    </section>
  );
}

function RepairCard({ row, queue, proposedAppointment, onSave }: {
  row: RepairRow;
  queue: Queue;
  proposedAppointment?: string;
  onSave: (carriedDate?: string) => void;
}) {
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
  const canCarry = open && (canEdit || Boolean(row.sourceHref));
  const taskStatus = row.task?.status;
  const statusLabel = taskStatus === "COMPLETED" ? "Done" : taskStatus === "NOT_STARTED" ? "Follow-up open"
    : taskStatus ? taskStatus.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : statuses[row.status];
  const needsAttention = taskStatus ? ["BLOCKED", "WAITING_ON_PARTS", "WAITING_ON_APPROVAL"].includes(taskStatus) : row.status === "BLOCKED";
  const blocker = row.task ? (needsAttention ? row.task.blockerReason : "") : row.status === "BLOCKED" ? row.blocker : "";
  const followingDay = new Date(`${row.planDate}T00:00:00Z`);
  followingDay.setUTCDate(followingDay.getUTCDate() + 1);
  const nextDate = followingDay.toISOString().slice(0, 10);
  const firstCarryDate = nextDate > queue.today ? nextDate : queue.today;
  const returnTo = `/board/repair-priorities?${new URLSearchParams({ date: queue.date, linkRow: row.id })}`;
  const schedule = new URLSearchParams({
    action: "new", purpose: "repair", localDate: queue.date,
    vehicleReference: row.vehicle, reason: row.summary.slice(0, 500), returnTo
  });
  if (row.durationMinutes) schedule.set("durationMinutes", String(row.durationMinutes));
  if (row.task) schedule.set("sourceTask", row.task.id);
  const activeAppointment = row.appointment && row.appointment.bookingStatus !== "CANCELLED";

  async function send(action: "save" | "claim" | "carry" | "comment" | "follow_up" | "progress", details: object = {}) {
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
        comment: "Comment posted.", follow_up: "Follow-up task linked.", progress: "Progress saved."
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
        <h2>{row.vehicle ? `${row.vehicle} · ` : ""}{row.summary}</h2>
        <p className={styles.meta}><span className={styles.badge} data-tone={!open ? "done" : needsAttention ? "blocked" : "open"}>{statusLabel}</span>
          <span>{mine ? `Assigned to you · ${owner?.name ?? "You"}` : owner?.name ?? (ownerId ? "Inactive owner" : "Unassigned")}</span>
          <span>{priorities[row.priority]} priority{row.durationMinutes ? ` · ${row.durationMinutes} min` : ""}</span></p>
        {row.nextAction && <p><strong>Next action</strong> · {row.nextAction}</p>}
        {blocker && <p><strong>Blocker</strong> · {blocker}</p>}
        {row.task && <p>Follow-up due {locationTime.format(new Date(row.task.dueAt))}</p>}
        {row.appointment ? (
          <p><Link href={`/appointments?view=board&appointment=${encodeURIComponent(row.appointment.appointmentNumber)}`}>{row.appointment.appointmentNumber}</Link>
            {" · "}{row.appointment.bookingStatus.toLowerCase()}
            {row.appointment.startsAt && ` · ${locationTime.format(new Date(row.appointment.startsAt))}`}
          </p>
        ) : null}
      </header>
      <div className={styles.actions} aria-label="Priority actions">
        {canClaim && <button className={styles.primary} disabled={busy} onClick={() => void send("claim")} type="button">Claim priority</button>}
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
      {(canCarry || row.sourceHref || queue.canPlan || (canEdit && !row.task)) && <details className={styles.more}>
      <summary>More actions</summary>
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
      </details>}
      {notice.message && <p role={notice.error ? "alert" : "status"}>{notice.message}</p>}
    </article>
  );
}

function PriorityComment({ comment }: { comment: RepairRow["comments"][number] }) {
  return <div className={styles.comment}>
    <small><strong>{comment.author.name}</strong> · <time dateTime={comment.createdAt}>{locationTime.format(new Date(comment.createdAt))}</time></small>
    <p>{comment.body}</p>
  </div>;
}
