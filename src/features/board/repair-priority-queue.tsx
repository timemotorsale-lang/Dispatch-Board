"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { withDispatchBoardReturn } from "@/components/layout/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { DAILY_FOCUS_TARGET } from "@/lib/daily-focus-policy";
import { dailyPriorityLimits, myStartDayHref, normalizeDailyPriorityGroup } from "@/lib/daily-priority-entry";
import { dailyPriorityWorksheet, priorityOwnerId, romanPriorityNumber, type PriorityWorksheet } from "@/lib/daily-priority-worksheet";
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
  coveredByFocus?: boolean;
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
  myPlan?: { assignedCount: number; focusCount: number; pendingCount: number; status: "NOT_STARTED" | "STARTED" | "NEEDS_REVIEW" | "CLOSED" };
  groupProgress?: Record<string, { total: number; done: number; open: number; focusItemId: string | null }>;
};

type GroupOperation = "claim" | "focus" | "carry" | "assign";
type GroupPreview = {
  previewToken: string;
  rows: { id: string; label: string; disposition: "eligible" | "completed" | "skipped"; reason: string }[];
  eligibleCount: number;
  completedCount: number;
  skippedCount: number;
  ownedCount: number;
  focusCount: number;
  focusWarning?: string;
  alreadyAdded?: boolean;
  sourceDate: string;
  destinationDate: string;
};
type GroupResult = { date: string; affectedCount: number; focusItemId: string | null; alreadyAdded: boolean; addedCount?: number; pendingCount?: number; warning?: string };
type CreatedResult = { groupId: string; date: string; count: number; addedCount?: number; pendingCount?: number; warning?: string };
type GroupRevision = "edit" | "append";
type GroupRevisionResult = { groupId: string; date: string; id?: string; title?: string; groupPosition?: number; addedCount?: number; pendingCount?: number; warning?: string; alreadyAdded?: boolean };

export function MyDaySummary({ plan, today, disabled, onRefresh }: {
  plan: NonNullable<Queue["myPlan"]>;
  today: string;
  disabled: boolean;
  onRefresh: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = plan.pendingCount > 0;
  const closed = plan.status === "CLOSED";
  const status = {
    NOT_STARTED: "Not started", STARTED: "Started", NEEDS_REVIEW: "Needs plan review", CLOSED: "Closed"
  }[plan.status];
  const action = closed ? "View daily plan" : plan.status === "STARTED" && !pending
    ? "Open My Daily Plan" : plan.status !== "NOT_STARTED" ? "Review updated plan"
      : plan.focusCount || pending ? "Review & Start My Day" : "Choose today's outcomes";

  async function prepare() {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "prepare_my_plan", planDate: today })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error ?? "Could not prepare your daily plan.");
      if (result.pendingCount > 0 || result.warning) {
        setNotice(result.warning ?? "Some work still needs review. Open your daily plan to resolve it.");
        onRefresh();
        return;
      }
      router.push(myStartDayHref);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "Could not prepare your daily plan.");
    } finally {
      setBusy(false);
    }
  }

  return <section className={styles.daySummary} aria-label="My day today">
    <div className={styles.dayMetrics}>
      <div><span>My assigned work</span><strong>{plan.assignedCount} items</strong></div>
      <div><span>My focus outcomes</span><strong>{plan.focusCount > DAILY_FOCUS_TARGET ? `${plan.focusCount} planned · target met` : `${plan.focusCount} of ${DAILY_FOCUS_TARGET} planned`}</strong></div>
      <div><span>Workday status</span><strong>{status}</strong></div>
    </div>
    <div className={styles.dayAction}>
      {disabled ? <div className={styles.actions}><button type="button" className={styles.primary} disabled>{action}</button></div> : pending && !closed
        ? <div className={styles.actions}><button type="button" className={styles.primary} onClick={() => void prepare()} disabled={busy || disabled}>{busy ? "Preparing plan…" : action}</button></div>
        : <div className={styles.actions}><Link className={styles.primary} href={myStartDayHref}>{action}</Link></div>}
      {pending && !closed && <small>{plan.pendingCount} assigned {plan.pendingCount === 1 ? "item" : "items"} to review for your plan</small>}
    </div>
    {notice && <p role="alert" className={styles.dayNotice}>{notice} <Link href={myStartDayHref}>Open my daily plan</Link></p>}
  </section>;
}

export function RepairPriorityQueue({ initialDate, initialToday, fixedDate, linkRow, linkGroup, linkAppointment, workspaceReturnTo }: {
  initialDate: string;
  initialToday: string;
  fixedDate: boolean;
  linkRow?: string;
  linkGroup?: string;
  linkAppointment?: string;
  workspaceReturnTo?: string | null;
}) {
  const [selectedDate, setSelectedDate] = useState(fixedDate ? initialDate : "");
  const [queue, setQueue] = useState<Queue | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [carriedTo, setCarriedTo] = useState("");
  const [groupResult, setGroupResult] = useState<{ groupId: string; operation: GroupOperation; result: GroupResult } | null>(null);
  const [composer, setComposer] = useState<{ date: string; viewerId: string; owner: Queue["staff"][number] | null } | null>(null);
  const [worksheet, setWorksheet] = useState<PriorityWorksheet>("all");
  const [created, setCreated] = useState<CreatedResult | null>(null);
  const [resolveHandoff, setResolveHandoff] = useState(Boolean(linkRow || linkGroup));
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
    if (resolveHandoff && linkGroup) params.set("linkGroup", linkGroup);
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
  }, [selectedDate, refresh, resolveHandoff, linkRow, linkGroup]);

  const hasHandoffRow = queue?.rows.some((row) => row.id === linkRow);
  useEffect(() => {
    if (resolveHandoff && linkRow && hasHandoffRow) {
      document.getElementById(`priority-${linkRow}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [resolveHandoff, linkRow, hasHandoffRow]);

  const staff = queue?.staff ?? [];
  const selectedStaff = staff.find((member) => worksheet === `staff:${member.id}`) ?? null;
  const activeWorksheet = worksheet.startsWith("staff:") && !selectedStaff ? "all" : worksheet;
  const sections = dailyPriorityWorksheet(queue?.rows ?? [], activeWorksheet);
  const hasHandoffGroup = sections.some((section) => section.group?.id === linkGroup);
  useEffect(() => {
    if (resolveHandoff && linkGroup && hasHandoffGroup && queue?.date === date) {
      const heading = document.getElementById(`daily-group-${linkGroup}`);
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "nearest" });
    }
  }, [resolveHandoff, linkGroup, hasHandoffGroup, queue?.date, date]);
  const hasCreatedGroup = created && sections.some((section) => section.group?.id === created.groupId);
  useEffect(() => {
    if (created && hasCreatedGroup) document.getElementById(`daily-group-${created.groupId}`)?.focus();
  }, [created, hasCreatedGroup]);

  const refreshing = !queue || queue.date !== date;
  const canPostHere = !selectedStaff || queue?.canPlan || selectedStaff.id === queue?.viewerId;
  const worksheets: { key: PriorityWorksheet; name: string; count: number; mine?: boolean }[] = [
    ...staff.filter((member) => member.id === queue?.viewerId).map((member) => ({
      key: `staff:${member.id}` as const, name: member.name, mine: true,
      count: queue?.rows.filter((row) => priorityOwnerId(row) === member.id).length ?? 0
    })),
    { key: "all", name: "All priorities", count: queue?.rows.length ?? 0 },
    { key: "unassigned", name: "Unassigned", count: queue?.rows.filter((row) => !priorityOwnerId(row)).length ?? 0 },
    ...staff.filter((member) => member.id !== queue?.viewerId).map((member) => ({
      key: `staff:${member.id}` as const, name: member.name,
      count: queue?.rows.filter((row) => priorityOwnerId(row) === member.id).length ?? 0
    }))
  ];
  function renderCard(row: RepairRow, data: Queue, rank: string) {
    return <RepairCard key={row.id} row={row} queue={data} rank={rank}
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
      <header className={styles.pageHeader}>
        <div>
          <h1>{date === (queue?.today ?? initialToday) ? "Today's Daily Priorities" : "Daily Priorities"}</h1>
          <Link href={withDispatchBoardReturn(`/board?date=${date}`, workspaceReturnTo)}>Dispatch Board</Link>
          {" · "}
          <Link href={`/appointments?view=calendar&localDate=${date}`}>Appointment calendar</Link>
        </div>
        <div className={styles.actions}>
          <button className={styles.primary} type="button" aria-expanded={Boolean(composer)}
            disabled={refreshing || date < queue.today || Boolean(composer) || !canPostHere} onClick={() => {
              if (!queue) return;
              setCreated(null);
              setComposer({ date, viewerId: queue.viewerId, owner: selectedStaff });
            }}>Add priority</button>
        </div>
      </header>
      {queue?.myPlan && <MyDaySummary plan={queue.myPlan} today={queue.today} disabled={Boolean(composer)} onRefresh={() => setRefresh((value) => value + 1)} />}
      <div className={styles.worksheets} role="group" aria-label="Priority worksheets">
        {worksheets.map((sheet) => <button key={sheet.key} type="button" className={styles.worksheet}
          aria-pressed={activeWorksheet === sheet.key} aria-label={sheet.name} aria-describedby={sheet.mine ? "my-priorities-label" : undefined} disabled={Boolean(composer)}
          onClick={() => { setWorksheet(sheet.key); setResolveHandoff(false); setCreated(null); setGroupResult(null); }}>
          {sheet.mine ? <><span id="my-priorities-label">My priorities</span> <small>· {sheet.name}</small></> : sheet.name}<span aria-hidden="true" className={styles.worksheetCount}>{sheet.count}</span>
        </button>)}
      </div>
      <div>
        <label>Plan date <input type="date" value={date} disabled={Boolean(composer)} onChange={(event) => {
          if (event.target.value) {
            setSelectedDate(event.target.value);
            setResolveHandoff(false);
            setCarriedTo("");
            setGroupResult(null);
          }
        }} /></label>
        {" "}
        <button disabled={Boolean(composer)} onClick={() => {
          setSelectedDate("");
          setResolveHandoff(false);
          setCarriedTo("");
          setGroupResult(null);
          setRefresh((value) => value + 1);
        }} type="button">Today</button>
        {" "}
        <button onClick={() => setRefresh((value) => value + 1)} type="button">Refresh</button>
      </div>
      {!canPostHere && <p>Only the assigned staff member or a planner can add priorities to this worksheet.</p>}
      {composer && <DailyPriorityComposer date={composer.date} viewerId={composer.viewerId} owner={composer.owner}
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
      {created && <p role="status">Priority posted with {created.count} {created.count === 1 ? "work item" : "work items"}{selectedStaff ? ` for ${selectedStaff.name}` : " for your team"}.
        {Boolean(created.addedCount) && <> Linked to <Link href={myStartDayHref}>your daily plan</Link>.</>}
        {created.warning && <> {created.warning} <Link href={myStartDayHref}>Review my plan</Link>.</>}
      </p>}
      {carriedTo && <p role="status">Priority carried forward. <Link href={withDispatchBoardReturn(`/board/repair-priorities?date=${carriedTo}`, workspaceReturnTo)}>Open {carriedTo}</Link></p>}
      {groupResult && <p className={styles.groupNotice} role="status">
        {groupResult.operation === "carry" ? `${groupResult.result.affectedCount} work items carried forward. ` : groupResult.operation === "focus" ? groupResult.result.alreadyAdded ? "Priority focus updated. " : "Priority added to your focus. " : `${groupResult.result.affectedCount} work items assigned. `}
        {groupResult.operation === "carry" && <Link href={withDispatchBoardReturn(`/board/repair-priorities?${new URLSearchParams({ date: groupResult.result.date, linkGroup: groupResult.groupId })}`, workspaceReturnTo)}>Open {groupResult.result.date}</Link>}
        {(groupResult.result.focusItemId || Boolean(groupResult.result.addedCount)) && <> <Link href={myStartDayHref}>Open in my focus</Link></>}
        {groupResult.result.warning && <> {groupResult.result.warning} <Link href={myStartDayHref}>Review my plan</Link>.</>}
        {!groupResult.result.warning && Boolean(groupResult.result.pendingCount) && <> {groupResult.result.pendingCount} items still need plan review.</>}
      </p>}
      {error ? <p role="alert">{error}</p> : !queue || queue.date !== date ? <p>Loading Daily Priorities…</p> :
        sections.length ? sections.map(({ rank, items }) => {
          const row = items[0].row;
          if (!row.group) return renderCard(row, queue, `${rank}.`);
          return <PriorityGroup key={`${queue.date}:${row.group.id}`} group={row.group} rank={rank} queue={queue}
            shownRows={items.map(({ row: item }) => item)}
            worksheet={activeWorksheet}
            highlighted={resolveHandoff && linkGroup === row.group.id}
            onRefresh={() => setRefresh((value) => value + 1)}
            onApplied={(operation, result) => {
              setGroupResult({ groupId: row.group!.id, operation, result });
              setResolveHandoff(false);
              setRefresh((value) => value + 1);
            }}>
            {items.map(({ row: item, label }) => renderCard(item, queue, `(${label})`))}
          </PriorityGroup>;
        }) : <p>{selectedStaff ? `No priorities assigned to ${selectedStaff.name} for this date.` : activeWorksheet === "unassigned" ? "No unassigned priorities for this date." : "No priorities have been published for this date."}</p>}
    </section>
  );
}

const groupActionLabels: Record<GroupOperation, string> = {
  claim: "Take priority", focus: "Add priority to my focus", carry: "Carry forward", assign: "Assign priority"
};

function isOpenPriority(row: RepairRow) {
  return row.task ? row.task.status !== "COMPLETED" : row.status !== "DONE";
}

function nextPlanDate(sourceDate: string, today: string) {
  const next = new Date(`${sourceDate}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return [next.toISOString().slice(0, 10), today].sort()[1];
}

export function PriorityGroup({ group, queue, rank, shownRows, worksheet = "all", highlighted, children, onRefresh, onApplied }: {
  group: NonNullable<RepairRow["group"]>;
  queue: Queue;
  rank: number;
  shownRows: RepairRow[];
  worksheet?: PriorityWorksheet;
  highlighted: boolean;
  children: ReactNode;
  onRefresh: () => void;
  onApplied: (operation: GroupOperation, result: GroupResult) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [operation, setOperation] = useState<GroupOperation | null>(null);
  const [revision, setRevision] = useState<GroupRevision | null>(null);
  const [revisionNotice, setRevisionNotice] = useState<{ operation: GroupRevision; result: GroupRevisionResult; otherWorksheet: boolean } | null>(null);
  const actionMenu = useRef<HTMLDetailsElement>(null);
  const groupRows = queue.rows.filter((row) => row.group?.id === group.id);
  const openRows = groupRows.filter(isOpenPriority);
  const readyUnassigned = openRows.filter((row) => row.status === "READY" && !priorityOwnerId(row) && !row.task);
  const mine = openRows.filter((row) => priorityOwnerId(row) === queue.viewerId);
  const today = queue.date === queue.today;
  const canTake = today && readyUnassigned.length > 0;
  const progress = queue.groupProgress?.[group.id] ?? { total: groupRows.length, done: groupRows.length - openRows.length, open: openRows.length, focusItemId: null };
  const canFocus = today && (readyUnassigned.length > 0 || mine.length > 0);
  const canCarry = openRows.length > 0 && (queue.canPlan || group.authorId === queue.viewerId || mine.length > 0 || (queue.date <= queue.today && readyUnassigned.length > 0));
  const canAssign = queue.canPlan && queue.date >= queue.today && readyUnassigned.length > 0;
  const canEditTitle = queue.date >= queue.today && (group.authorId === queue.viewerId || queue.canPlan);
  const canAppend = queue.date >= queue.today;
  const editing = Boolean(operation || revision);
  const partialWorksheet = shownRows.length !== groupRows.length;
  const detailsId = `daily-group-items-${group.id}`;
  function choose(action: GroupOperation) {
    if (actionMenu.current) actionMenu.current.open = false;
    setOperation(action);
  }
  function chooseRevision(action: GroupRevision) {
    if (actionMenu.current) actionMenu.current.open = false;
    setRevisionNotice(null);
    setRevision(action);
  }
  return <section className={styles.group} data-highlighted={highlighted || undefined} aria-labelledby={`daily-group-${group.id}`}>
    <header className={styles.groupHeading}>
      <div className={styles.groupTitle}>
        <h2 id={`daily-group-${group.id}`} tabIndex={-1} className={styles.headingText}>
          <span className={styles.rank} aria-hidden="true">{rank}.</span><span>{group.title}</span>
        </h2>
        <p>Posted by {group.author.name} · {progress.done} of {progress.total} done
          {(partialWorksheet || groupRows.length !== progress.total) && <> · {shownRows.length} shown · {shownRows.filter((row) => !isOpenPriority(row)).length} done here</>}
        </p>
      </div>
      <div className={styles.groupActions} aria-label="Whole priority actions">
        {canTake && <button type="button" className={styles.primary} disabled={editing} aria-expanded={operation === "claim"} onClick={() => choose("claim")}>Take priority</button>}
        {canCarry && <button type="button" disabled={editing} aria-expanded={operation === "carry"} onClick={() => choose("carry")}>Carry forward</button>}
        {canEditTitle && <button type="button" disabled={editing} aria-expanded={revision === "edit"} onClick={() => chooseRevision("edit")}>Edit priority</button>}
        {canAppend && <button type="button" disabled={editing} aria-expanded={revision === "append"} onClick={() => chooseRevision("append")}>+ Add subtask</button>}
        {progress.focusItemId && <Link href={myStartDayHref}>Open in my focus</Link>}
        {(canFocus || canAssign) && <details className={styles.groupMenu} ref={actionMenu}>
          <summary>More actions</summary>
          <div>
            {canFocus && <button type="button" disabled={editing} onClick={() => choose("focus")}>{progress.focusItemId ? "Update my focus" : "Add to my focus"}</button>}
            {canAssign && <button type="button" disabled={editing} onClick={() => choose("assign")}>Assign priority</button>}
          </div>
        </details>}
        <button type="button" className={styles.groupCollapse} aria-expanded={expanded} aria-controls={detailsId}
          onClick={() => setExpanded((value) => !value)} aria-label={expanded ? "Collapse priority work items" : "Expand priority work items"}>
          {expanded ? "−" : "+"}
        </button>
      </div>
    </header>
    {operation && <GroupActionEditor key={operation} group={group} queue={queue} operation={operation}
      canCarryWithoutClaim={queue.canPlan || group.authorId === queue.viewerId || mine.length > 0 || openRows.some((row) => row.sourceHref)}
      onCancel={() => setOperation(null)} onRefresh={onRefresh} onApplied={(result) => { setOperation(null); onApplied(operation, result); }} />}
    {revisionNotice && <p className={styles.groupNotice} role="status">
      {revisionNotice.operation === "edit" ? "Priority name saved." : revisionNotice.result.alreadyAdded ? "Subtask was already saved." : "Subtask added."}
      {revisionNotice.otherWorksheet && <> View All priorities to see all work items.</>}
      {Boolean(revisionNotice.result.addedCount) && <> Linked to <Link href={myStartDayHref}>your daily plan</Link>.</>}
      {revisionNotice.result.warning && <> {revisionNotice.result.warning} <Link href={myStartDayHref}>Review my plan</Link>.</>}
      {!revisionNotice.result.warning && Boolean(revisionNotice.result.pendingCount) && <> {revisionNotice.result.pendingCount} items still need plan review.</>}
    </p>}
    {revision && <GroupRevisionEditor key={revision} operation={revision} group={group} queue={queue}
      fullyComplete={progress.total > 0 && progress.done === progress.total} onRefresh={onRefresh} onCancel={() => setRevision(null)}
      onApplied={(result, another) => { setRevisionNotice({ operation: revision, result, otherWorksheet: revision === "append" && worksheet !== "all" });
        if (!another) setRevision(null);
        if (revision === "append") setExpanded(true);
        onRefresh();
      }} />}
    <div className={styles.groupItems} id={detailsId} hidden={!expanded || undefined}>{children}</div>
  </section>;
}

export function GroupRevisionEditor({ operation, group, queue, fullyComplete, onCancel, onRefresh, onApplied }: {
  operation: GroupRevision;
  group: NonNullable<RepairRow["group"]>;
  queue: Queue;
  fullyComplete: boolean;
  onCancel: () => void;
  onRefresh: () => void;
  onApplied: (result: GroupRevisionResult, another: boolean) => void;
}) {
  const editingTitle = operation === "edit";
  const [expectedTitle] = useState(group.title);
  const [title, setTitle] = useState(group.title);
  const [summary, setSummary] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [priority, setPriority] = useState(2);
  const [ownerUserId, setOwnerUserId] = useState("");
  const [confirmedReopen, setConfirmedReopen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [error, setError] = useState("");
  const pendingRequests = useRef(new Map<string, string>());
  const headingId = `group-revision-${group.id}`;
  const valid = editingTitle ? title.trim().length > 0 && title.trim() !== expectedTitle : summary.trim().length > 0 && (!fullyComplete || confirmedReopen);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !valid && !unconfirmed) return;
    const another = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "another";
    setBusy(true);
    setError("");
    let storageKey: string | undefined;
    try {
      const entry = editingTitle ? { action: "edit_group", groupId: group.id, planDate: queue.date, expectedTitle, title: title.trim() }
        : { action: "append_subtask", groupId: group.id, planDate: queue.date, summary: summary.trim(), vehicle: vehicle.trim(), priority,
          ownerUserId: ownerUserId || null, confirmedReopen };
      let requestId: string | undefined;
      if (!editingTitle) {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ groupId: group.id, planDate: queue.date, summary: summary.trim(), vehicle: vehicle.trim(), priority, ownerUserId: ownerUserId || null }))));
        storageKey = `daily-priority-append:${queue.viewerId}:${Array.from(digest, (part) => part.toString(16).padStart(2, "0")).join("")}`;
        requestId = pendingRequests.current.get(storageKey);
        try { requestId ??= sessionStorage.getItem(storageKey) ?? undefined; } catch { /* Storage may be unavailable. */ }
        requestId ??= crypto.randomUUID();
        pendingRequests.current.set(storageKey, requestId);
        try { sessionStorage.setItem(storageKey, requestId); } catch { /* Keep the retry identity in this form. */ }
        setUnconfirmed(true);
      }
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...entry, ...(requestId ? { requestId } : {}) }) });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result || result.groupId !== group.id) {
        // Validation and stale state errors are definitive; an unavailable server or unreadable acknowledgement is not.
        if (result && [400, 401, 403, 404, 409].includes(response.status)) setUnconfirmed(false);
        if (response.status === 409) onRefresh();
        throw new Error(result?.error ?? "Could not confirm the save. Please try again.");
      }
      if (storageKey) {
        pendingRequests.current.delete(storageKey);
        try { sessionStorage.removeItem(storageKey); } catch { /* The save succeeded. */ }
      }
      setUnconfirmed(false);
      if (another) { setSummary(""); setVehicle(""); setConfirmedReopen(false); }
      onApplied(result, !editingTitle && another);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this change.");
    } finally { setBusy(false); }
  }

  return <form className={`${styles.editor} ${styles.groupEditor}`} onSubmit={submit} aria-labelledby={headingId}>
    <h3 id={headingId}>{editingTitle ? "Edit priority name" : "Add subtask"}</h3>
    <p className={styles.groupHint}>{editingTitle ? "The name changes across plan dates. Work items, owners and approved daily outcomes stay unchanged." : `Add a work item to this priority for ${queue.date}. Existing work and owners stay unchanged.`}</p>
    <fieldset disabled={busy || unconfirmed} className={`${styles.entryFields} ${editingTitle ? "" : styles.revisionFields}`}>
      {editingTitle ? <label>Priority name <input required maxLength={dailyPriorityLimits.title} value={title} onChange={(event) => setTitle(event.target.value)} /></label> : <>
        <label className={styles.revisionSummary}>Work to do <input required maxLength={dailyPriorityLimits.summary} value={summary} placeholder="e.g. Order remaining parts" onChange={(event) => setSummary(event.target.value)} /></label>
        <label>Vehicle (optional) <input maxLength={dailyPriorityLimits.vehicle} value={vehicle} onChange={(event) => setVehicle(event.target.value)} /></label>
        <label>Assign to <select value={ownerUserId} onChange={(event) => setOwnerUserId(event.target.value)}>
          <option value="">Unassigned</option><option value={queue.viewerId}>Myself</option>
          {queue.canPlan && queue.staff.filter((staff) => staff.id !== queue.viewerId).map((staff) => <option key={staff.id} value={staff.id}>{staff.name}</option>)}
        </select></label>
        <label>Priority <select value={priority} onChange={(event) => setPriority(Number(event.target.value))}>
          {[1, 2, 3].map((level) => <option key={level} value={level}>{priorities[level]}</option>)}
        </select></label>
        {(fullyComplete || confirmedReopen) && <label className={`${styles.checkOption} ${styles.revisionSummary}`}><input type="checkbox" required={fullyComplete} checked={confirmedReopen} onChange={(event) => setConfirmedReopen(event.target.checked)} /> Reopen this completed priority by adding an open subtask.</label>}
      </>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {unconfirmed && !busy && <p className={styles.groupHint}>Retry the same subtask to check whether it was saved. Its details are locked to prevent a duplicate.</p>}
    <div className={styles.actions}>
      <button type="submit" className={styles.primary} disabled={busy || !valid && !unconfirmed}>{busy ? "Saving…" : unconfirmed ? "Retry save" : editingTitle ? "Save priority" : "Save subtask"}</button>
      {!editingTitle && <button type="submit" value="another" disabled={busy || !valid && !unconfirmed}>{unconfirmed ? "Retry & add another" : "Save & add another"}</button>}
      <button type="button" disabled={busy || unconfirmed} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

function GroupActionEditor({ group, queue, operation, canCarryWithoutClaim, onCancel, onRefresh, onApplied }: {
  group: NonNullable<RepairRow["group"]>;
  queue: Queue;
  operation: GroupOperation;
  canCarryWithoutClaim: boolean;
  onCancel: () => void;
  onRefresh: () => void;
  onApplied: (result: GroupResult) => void;
}) {
  const earliest = nextPlanDate(queue.date, queue.today);
  const [destinationDate, setDestinationDate] = useState(earliest);
  const [assignToMe, setAssignToMe] = useState(!canCarryWithoutClaim);
  const ownOpenRows = queue.rows.some((row) => row.group?.id === group.id && isOpenPriority(row) && priorityOwnerId(row) === queue.viewerId);
  const [addToFocus, setAddToFocus] = useState(operation === "claim" || operation === "carry" && earliest === queue.today && (!canCarryWithoutClaim || ownOpenRows));
  const [ownerUserId, setOwnerUserId] = useState("");
  const [preview, setPreview] = useState<GroupPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const titleId = `group-action-${group.id}`;
  const focusAllowed = operation === "claim" || operation === "carry" && destinationDate === queue.today;
  const wantsFocus = operation === "focus" || (focusAllowed && addToFocus);
  const changeOptions = () => { setPreview(null); setError(""); };
  const updatingFocus = operation === "focus" && Boolean(queue.groupProgress?.[group.id]?.focusItemId);
  const title = updatingFocus ? "Update my focus" : groupActionLabels[operation];
  const canConfirm = preview && (!preview.focusWarning || operation !== "focus") && (preview.eligibleCount > 0 || wantsFocus && preview.focusCount > 0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || preview && !canConfirm) return;
    setBusy(true);
    setError("");
    const applying = Boolean(preview);
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: applying ? "group_apply" : "group_preview", groupId: group.id, operation, sourceDate: queue.date,
          ...(operation === "carry" ? { destinationDate, assignToMe } : {}),
          ...(operation === "assign" ? { ownerUserId } : {}),
          addToFocus: wantsFocus,
          ...(preview ? { previewToken: preview.previewToken } : {})
        })
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload) {
        if (response.status === 409) { setPreview(null); onRefresh(); }
        throw new Error(payload?.error ?? "Could not update this priority. Please refresh and try again.");
      }
      if (applying) onApplied(payload);
      else setPreview(payload);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update this priority.");
    } finally {
      setBusy(false);
    }
  }

  return <form className={`${styles.editor} ${styles.groupEditor}`} onSubmit={submit} aria-labelledby={titleId}>
    <h3 id={titleId}>{title}</h3>
    <p>Applies to the whole priority on {queue.date}, not only the selected staff worksheet.</p>
    <fieldset className={styles.entryFields} disabled={busy}>
      {operation === "carry" && <>
        <label>New plan date <input type="date" required min={earliest} value={destinationDate} onChange={(event) => { setDestinationDate(event.target.value); changeOptions(); }} /></label>
        <label className={styles.checkOption}><input type="checkbox" checked={assignToMe} onChange={(event) => { setAssignToMe(event.target.checked); if (event.target.checked && destinationDate === queue.today) setAddToFocus(true); changeOptions(); }} /> Assign available work to me</label>
        <p className={styles.groupHint}>Completed work stays on its original date. Existing owners and linked work are preserved.</p>
      </>}
      {operation === "claim" && <p className={styles.groupHint}>Take the available work. Work assigned to someone else stays with them.</p>}
      {operation === "focus" && <p className={styles.groupHint}>{updatingFocus ? "Update the existing outcome with your eligible work items, including available work you claim now." : "Add one outcome for your work in this priority, including available work you claim now."}</p>}
      {operation === "assign" && <label>Staff member <select required value={ownerUserId} onChange={(event) => { setOwnerUserId(event.target.value); changeOptions(); }}>
        <option value="">Choose staff member</option>
        {queue.staff.map((staff) => <option key={staff.id} value={staff.id}>{staff.name}</option>)}
      </select></label>}
      {focusAllowed && <label className={styles.checkOption}><input type="checkbox" checked={addToFocus} onChange={(event) => { setAddToFocus(event.target.checked); changeOptions(); }} /> Add to my focus as one outcome</label>}
    </fieldset>
    {preview && <div className={styles.preview} aria-live="polite">
      <div className={styles.previewCounts}>
        <span><strong>{preview.eligibleCount}</strong> eligible</span>
        <span><strong>{preview.completedCount}</strong> completed</span>
        <span><strong>{preview.skippedCount}</strong> skipped</span>
        {preview.ownedCount > 0 && <span><strong>{preview.ownedCount}</strong> already yours</span>}
        {wantsFocus && <span><strong>{preview.focusCount}</strong> for your focus</span>}
      </div>
      <details className={styles.previewDetails}>
        <summary>Review work items ({preview.rows.length})</summary>
        <ul>{preview.rows.map((row) => <li key={row.id}><span>{row.label}</span><small>{row.disposition === "eligible" ? "Eligible" : row.disposition === "completed" ? "Completed" : "Skipped"}{row.reason ? ` · ${row.reason}` : ""}</small></li>)}</ul>
      </details>
      {preview.focusWarning && <p role={operation === "focus" ? "alert" : "status"}>{preview.focusWarning}</p>}
      {preview.alreadyAdded && <p>Existing focus outcome will be updated rather than duplicated. <Link href={myStartDayHref}>Open in my focus</Link></p>}
      {!canConfirm && !preview.focusWarning && !preview.alreadyAdded && <p>No eligible work to update.</p>}
    </div>}
    {error && <p role="alert">{error}</p>}
    <div className={styles.actions}>
      <button type="submit" className={styles.primary} disabled={busy || Boolean(preview && !canConfirm)}>
        {busy ? "Checking…" : preview ? `Confirm ${operation === "carry" ? "carry forward" : operation === "claim" ? "take priority" : operation === "assign" ? "assignment" : updatingFocus ? "focus update" : "add to focus"}` : "Preview changes"}
      </button>
      <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

function DailyPriorityComposer({ date, today, viewerId, owner, onMoveToToday, onCancel, onCreated }: {
  date: string;
  today: string;
  viewerId: string;
  owner: Queue["staff"][number] | null;
  onMoveToToday: (date: string) => void;
  onCancel: () => void;
  onCreated: (result: CreatedResult) => void;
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
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(owner ? [date, entry, owner.id] : [date, entry]))));
      const storageKey = `daily-priority-post:${viewerId}:${Array.from(digest, (part) => part.toString(16).padStart(2, "0")).join("")}`;
      let key = pendingRequests.current.get(storageKey);
      try { key ??= sessionStorage.getItem(storageKey) ?? undefined; } catch { /* Storage may be unavailable. */ }
      key ??= crypto.randomUUID();
      pendingRequests.current.set(storageKey, key);
      try { sessionStorage.setItem(storageKey, key); } catch { /* Keep retry identity in memory for this form. */ }
      setUnconfirmed(true);
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...entry, action: "create_group", requestId: key, planDate: date, ownerUserId: owner?.id ?? null })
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
    <h2 id="new-daily-priority">{owner ? `Add a priority for ${owner.name}` : "Add a team priority"}</h2>
    <p>Posting for {date}. {owner ? `All work items will be assigned to ${owner.name}.` : "Each work item starts unassigned so someone on your team can claim it."}</p>
    {date < today && !unconfirmed && <div className={styles.actions}>
      <p>This plan date has passed. Move the draft to today to post new work.</p>
      <button type="button" disabled={busy} onClick={() => { setError(""); onMoveToToday(today); }}>Move draft to today</button>
    </div>}
    <fieldset className={styles.entryFields} disabled={busy}>
      <label>Priority name <input name="title" readOnly={unconfirmed} required maxLength={dailyPriorityLimits.title} placeholder="e.g. Repairs to get moving" /></label>
      {rows.map((id, index) => <fieldset key={id} className={styles.workItem}>
        <legend>Work item ({romanPriorityNumber(index + 1)})</legend>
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

export function RepairCard({ row, queue, rank, initiallyExpanded, proposedAppointment, onSave, workspaceReturnTo }: {
  row: RepairRow;
  queue: Queue;
  rank: string;
  initiallyExpanded: boolean;
  proposedAppointment?: string;
  workspaceReturnTo?: string | null;
  onSave: (carriedDate?: string) => void;
}) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ message: "", error: false });
  const [editor, setEditor] = useState<"comment" | "assist" | "request_handoff" | "release" | "reassign" | "follow_up" | "blocked" | null>(null);
  const [commentRequestId, setCommentRequestId] = useState("");
  const owner = row.task?.assignedUser ?? queue.staff.find((staff) => staff.id === row.ownerUserId);
  const ownerId = priorityOwnerId(row);
  const mine = queue.viewerId === ownerId;
  const canEdit = queue.canPlan || mine;
  const open = row.task ? row.task.status !== "COMPLETED" : row.status !== "DONE";
  const canClaim = open && row.planDate === queue.today && row.status === "READY" && !ownerId && !row.task;
  const canCollaborate = open && Boolean(ownerId) && !mine;
  const canRelease = open && mine && !row.task && row.status === "READY";
  const canReassign = queue.canPlan && open && !row.task;
  const groupFocusId = row.group ? queue.groupProgress?.[row.group.id]?.focusItemId : null;
  const coveredByFocus = row.coveredByFocus ?? Boolean(row.focusItemId);
  const groupOwnFocus = Boolean(groupFocusId && mine && coveredByFocus);
  const canFollowUp = open && !row.task && canEdit && (!ownerId || mine || queue.canAssignTasks);
  const canCarry = open && (canEdit || Boolean(row.sourceHref) || row.group?.authorId === queue.viewerId);
  const taskStatus = row.task?.status;
  const statusLabel = taskStatus === "COMPLETED" ? "Done" : taskStatus === "NOT_STARTED" ? "Follow-up open"
    : taskStatus ? taskStatus.toLowerCase().replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()) : statuses[row.status];
  const needsAttention = taskStatus ? ["BLOCKED", "WAITING_ON_PARTS", "WAITING_ON_APPROVAL"].includes(taskStatus) : row.status === "BLOCKED";
  const ownerLabel = mine ? `Assigned to you · ${owner?.name ?? "You"}` : owner?.name ?? (ownerId ? "Inactive owner" : "Unassigned");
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

  async function send(action: "save" | "claim" | "carry" | "comment" | "assist" | "request_handoff" | "release" | "reassign" | "follow_up" | "progress" | "add_focus", details: object = {}) {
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
      const message = {
        save: "Priority updated.", claim: payload.focusItemId || payload.addedCount > 0 ? "Priority assigned to you and linked to your focus." : "Priority assigned to you.", carry: "Priority moved.",
        comment: "Comment posted.", follow_up: "Follow-up task linked.", progress: "Progress saved.",
        add_focus: payload.alreadyAdded ? "Already in your focus." : "Added to your focus.",
        assist: "Assistance recorded. The existing owner remains responsible.",
        request_handoff: "Handoff requested. Ownership has not changed.",
        release: "Priority released to the unassigned queue.",
        reassign: ownerId ? "Ownership transferred." : "Priority assigned."
      }[action];
      setNotice({ message: `${message}${payload.warning ? ` ${payload.warning}` : ""}`, error: false });
      onSave(action === "carry" ? payload.date : undefined);
    } catch (error) {
      setNotice({ message: error instanceof Error ? error.message : "Could not update this priority.", error: true });
    } finally {
      setBusy(false);
    }
  }

  function submitInline(event: FormEvent<HTMLFormElement>, action: "comment" | "assist" | "request_handoff" | "release" | "reassign" | "follow_up" | "progress", extras: object = {}) {
    event.preventDefault();
    void send(action, { ...Object.fromEntries(new FormData(event.currentTarget)), ...extras });
  }

  function openEditor(action: NonNullable<typeof editor>) {
    if (editor === action) { setEditor(null); return; }
    if (["comment", "assist", "request_handoff"].includes(action)) setCommentRequestId(window.crypto.randomUUID());
    setEditor(action);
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
      <header className={styles.cardHeader}>
        <Heading><button type="button" className={styles.cardToggle} aria-expanded={expanded}
          aria-controls={detailsId} onClick={() => setExpanded((value) => !value)}>
          <span className={styles.headingText}><span className={styles.rank} aria-hidden="true">{rank}</span><span>{row.vehicle ? `${row.vehicle} · ` : ""}{row.summary}</span></span>
          <svg aria-hidden="true" className={styles.cardChevron} width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button></Heading>
        <div className={styles.rowOwner}>
          <span className={styles.ownerLabel}>{ownerLabel}</span>
          <span className={styles.badge} data-tone={!open ? "done" : needsAttention ? "blocked" : "open"}>{statusLabel}</span>
        </div>
      </header>
      <div id={detailsId} className={styles.cardDetails} hidden={!expanded}>
        <p className={styles.meta}><span>{priorities[row.priority]} priority{row.durationMinutes ? ` · ${row.durationMinutes} min` : ""}</span></p>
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
        {coveredByFocus ? <Link href={myStartDayHref}>{groupOwnFocus ? "Open priority in my focus" : "Open in my focus"}</Link> :
          (open && mine && row.planDate === queue.today && groupFocusId) ? <Link href={myStartDayHref}>Review in my daily plan</Link> :
          (open && mine && row.planDate === queue.today) &&
          <button disabled={busy} type="button" onClick={() => void send("add_focus", { claim: false, mustCloseToday: false, planDate: row.planDate })}>
            Add to my focus
          </button>}
        {row.task && <Link className={styles.primary} href={`/tasks/${encodeURIComponent(row.task.id)}`}>Open task</Link>}
        {!row.task && open && canEdit && <button className={styles.primary} disabled={busy} onClick={() => void send("progress", { status: "DONE" })} type="button">Mark done</button>}
        <button disabled={busy} type="button" aria-expanded={editor === "comment"} onClick={() => openEditor("comment")}>Add comment</button>
        {canFollowUp && <button disabled={busy} type="button" aria-expanded={editor === "follow_up"} onClick={() => setEditor(editor === "follow_up" ? null : "follow_up")}>Create follow-up task</button>}
        {!row.task && open && canEdit && <button disabled={busy} type="button" aria-expanded={editor === "blocked"} onClick={() => setEditor(editor === "blocked" ? null : "blocked")}>{row.status === "BLOCKED" ? "Update blocker" : "Blocked"}</button>}
      </div>
      {(canCollaborate || canRelease || canReassign) && <details className={styles.ownershipActions}>
        <summary>Ownership & collaboration</summary>
        <div className={styles.actions}>
          {canCollaborate && <>
            <button disabled={busy} type="button" aria-expanded={editor === "assist"} onClick={() => openEditor("assist")}>Assist</button>
            <button disabled={busy} type="button" aria-expanded={editor === "request_handoff"} onClick={() => openEditor("request_handoff")}>Request handoff</button>
          </>}
          {canRelease && <button disabled={busy} type="button" aria-expanded={editor === "release"} onClick={() => openEditor("release")}>Release</button>}
          {canReassign && <button disabled={busy} type="button" aria-expanded={editor === "reassign"} onClick={() => openEditor("reassign")}>{ownerId ? "Reassign" : "Assign"}</button>}
        </div>
      </details>}
      {(editor === "comment" || editor === "assist" || editor === "request_handoff") && <form className={styles.editor} onSubmit={(event) => submitInline(event, editor, { requestId: commentRequestId })}>
        {editor !== "comment" && <p>{editor === "assist" ? "Record your contribution. The assigned owner remains accountable." : "Ask the current owner or a planner to transfer this work. This request does not change ownership."}</p>}
        <label>{editor === "assist" ? "How did you assist?" : editor === "request_handoff" ? "Reason for handoff" : "Comment"} <textarea name="comment" rows={2} maxLength={1000} required /></label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy} type="submit">{editor === "assist" ? "Record assistance" : editor === "request_handoff" ? "Send handoff request" : "Post comment"}</button><button disabled={busy} type="button" onClick={() => setEditor(null)}>Cancel</button></div>
      </form>}
      {editor === "release" && canRelease && <form className={styles.editor} onSubmit={(event) => submitInline(event, "release")}>
        <p>Return this unstarted work to the shared unassigned queue so another staff member can claim it. It will no longer be included in your active daily plan.</p>
        <label>Reason (optional) <textarea name="reason" rows={2} maxLength={500} /></label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy} type="submit">Confirm release</button><button disabled={busy} type="button" onClick={() => setEditor(null)}>Cancel</button></div>
      </form>}
      {editor === "reassign" && canReassign && <form className={styles.editor} onSubmit={(event) => submitInline(event, "reassign")}>
        <p>Keep the work and its progress intact. The new owner will review it in their own daily plan.</p>
        <label>New owner <select name="ownerUserId" required defaultValue="">
          <option value="">Choose staff member</option>
          {queue.staff.filter((member) => member.id !== ownerId).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></label>
        <label>Reason <textarea name="reason" rows={2} maxLength={500} required /></label>
        <div className={styles.actions}><button className={styles.primary} disabled={busy} type="submit">{ownerId ? "Confirm transfer" : "Confirm assignment"}</button><button disabled={busy} type="button" onClick={() => setEditor(null)}>Cancel</button></div>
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
                {!row.task && <input type="hidden" name="ownerUserId" value={row.ownerUserId ?? ""} />}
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
