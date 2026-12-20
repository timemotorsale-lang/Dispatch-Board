import Link from "next/link";
import type { PriorityGroupProgress, PriorityItemProgress } from "@/server/repositories/workday-workbook-repository";
import styles from "./expandable-focus-details.module.css";

type FocusDetails = {
  outcome: string;
  steps?: string[];
  priority: string;
  mustCloseToday: boolean;
  riskNote?: string | null;
  supportNeeded?: string | null;
  progressUpdate?: string | null;
  convertedTaskId?: string | null;
  priorityGroupProgress?: PriorityGroupProgress | null;
  priorityItemProgress?: PriorityItemProgress | null;
};

export function groupFocusProgressLabel(item: FocusDetails) {
  const progress = item.priorityGroupProgress;
  if (progress === undefined && item.priorityItemProgress !== undefined) {
    const row = item.priorityItemProgress;
    return !row ? "Shared priority progress unavailable" : !row.assignedToMe ? "No longer assigned to you" : row.done ? "Shared priority completed" : `Shared priority · ${row.status.replaceAll("_", " ").toLocaleLowerCase()}`;
  }
  return progress === undefined ? null : progress === null ? "Shared priority progress unavailable" : !progress.personalTotal ? "No work items currently assigned to you" :
    `My work: ${progress.personalDone}/${progress.personalTotal} done · Team: ${progress.done}/${progress.total} done`;
}

export function canCompleteGroupFocus(item: FocusDetails) {
  const progress = item.priorityGroupProgress;
  if (item.priorityItemProgress !== undefined) return Boolean(item.priorityItemProgress?.assignedToMe && item.priorityItemProgress.done);
  return progress === undefined || Boolean(progress && progress.personalTotal > 0 && progress.personalDone === progress.personalTotal);
}

export function hasCurrentPriorityOwnership(item: FocusDetails) {
  if (item.priorityGroupProgress !== undefined) return Boolean(item.priorityGroupProgress?.personalTotal);
  if (item.priorityItemProgress !== undefined) return Boolean(item.priorityItemProgress?.assignedToMe);
  return true;
}

type FocusSource = {
  actionLabel: string;
  description: string;
  href?: string | null;
  isOperationalRecord: boolean;
  label: string;
};

function getFallbackSource(item: FocusDetails): FocusSource {
  if (item.convertedTaskId) {
    return {
      actionLabel: "Open linked task",
      description: "Converted task workspace record.",
      href: `/tasks/${encodeURIComponent(item.convertedTaskId)}`,
      isOperationalRecord: true,
      label: "Task"
    };
  }

  return {
    actionLabel: "Convert to task",
    description: "Manual daily focus item.",
    href: null,
    isOperationalRecord: false,
    label: "Manual"
  };
}

export function ExpandableFocusDetails({ converting = false, disabled = false, item, onConvertToTask, source }: { converting?: boolean; disabled?: boolean; item: FocusDetails; onConvertToTask?: () => void; source?: FocusSource }) {
  const resolvedSource = source ?? getFallbackSource(item);
  return <details className={styles.details}>
    <summary aria-label={`Read details: ${item.outcome}`} title={item.outcome}>
      <strong>{item.outcome}</strong>
      <small>{item.priority.toLocaleLowerCase()} · {item.mustCloseToday ? "must close" : "flexible"} · <span className={resolvedSource.isOperationalRecord ? styles.linked : styles.manual}>{resolvedSource.label}</span> · <em>Read details</em></small>
      {groupFocusProgressLabel(item) && <small>{groupFocusProgressLabel(item)}</small>}
    </summary>
    <div className={styles.body}>
      <dl>
        <dt>Source</dt><dd>{resolvedSource.description}</dd>
        <dt>Full outcome</dt><dd>{item.outcome}</dd>
        {item.priorityGroupProgress?.title && item.priorityGroupProgress.title !== item.outcome && <><dt>Current priority name</dt><dd>{item.priorityGroupProgress.title}</dd></>}
        {item.priorityGroupProgress ? <><dt>Shared work items (live)</dt><dd><ol>{item.priorityGroupProgress.items.map((work) => <li key={work.id}>{work.label} — {work.done ? "Done" : work.status.replaceAll("_", " ").toLocaleLowerCase()}{work.assignedToMe ? " · My work" : ""} · {work.movedFromFocusDate ? "Moved to " : ""}{work.planDate}</li>)}</ol></dd></> : item.priorityGroupProgress === undefined && !!item.steps?.length && <><dt>Steps</dt><dd><ol>{item.steps.map((step, index) => <li key={index}>{step}</li>)}</ol></dd></>}
        <dt>Latest saved progress</dt><dd>{item.progressUpdate || "No progress update saved yet."}</dd>
        {item.riskNote ? <><dt>Risk / blocker</dt><dd>{item.riskNote}</dd></> : null}
        {item.supportNeeded ? <><dt>Support needed</dt><dd>{item.supportNeeded}</dd></> : null}
      </dl>
      {resolvedSource.href ? <Link href={resolvedSource.href}>{resolvedSource.actionLabel}</Link> : onConvertToTask ? <button disabled={disabled || converting} onClick={onConvertToTask} type="button">{converting ? "Creating task…" : "Convert to task"}</button> : null}
    </div>
  </details>;
}
