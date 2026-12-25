"use client";

import Link from "next/link";
import { chicagoToday } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import { followUpBlockReason, followUpDateLabel } from "../domain/follow-up";
import { formValues, useAccountAction, type AccountDetail } from "./account-workspace";
import styles from "./collections.module.css";
import type { AccountActivity } from "../domain/account-activity";

/** The scheduled date is a Collections account fact; one linked task carries it to Dispatch. */
export function FollowUpPanel({ d, note, onNoteLinked }: { d: AccountDetail; note?: AccountActivity | null; onNoteLinked?: () => void }) {
  const { busy, run, feedback } = useAccountAction(d.account.id);
  const saved: string | null = d.account.nextActionAt ?? null;
  const date = saved ? chicagoToday(new Date(saved)) : null;
  const today = chicagoToday();
  const blocked = followUpBlockReason(d.account, (d.activeFlags ?? []).map((f: { type: string }) => f.type));
  const task = d.followUpTask;
  const status = blocked && saved ? "Paused" : followUpDateLabel(saved, today);

  return (
    <section className={styles.panel} id="follow-up" aria-labelledby="follow-up-heading">
      <h2 id="follow-up-heading">Follow-up</h2>
      {note && <p className={styles.muted}>From note: {note.detail}</p>}
      <p>
        <strong>{status}{date ? ` · ${formatDay(date)}` : ""}</strong>
        {" · "}{task?.assignedUserName || d.assignedCollectorName || "Collections manager (if unassigned)"}
      </p>
      {task ? (
        <p className={styles.muted}><Link href={`/tasks/${task.id}`}>Open linked Dispatch task</Link>{task.status === "COMPLETED" ? " · Completed on the board; confirm or reschedule below." : ""}{task.ownerEligible === false ? " · Assigned staff no longer has Collections access. Ask a manager to reassign the account." : ""}</p>
      ) : saved && !blocked ? <p className={styles.muted}>No active Dispatch reminder. Check the account owner and save a date again.</p> : null}
      {feedback}
      {blocked ? <p className={styles.muted}>{blocked}</p> : (
        <form key={saved ?? "unscheduled"} className={styles.form} onSubmit={event => {
          const values = formValues(event);
          void run("SET_NEXT_ACTION", { nextActionAt: values.nextActionAt, expectedNextActionAt: saved, ...(note ? { noteId: note.id } : {}) }, onNoteLinked);
        }}>
          <label>Follow-up date<input type="date" name="nextActionAt" required min={today} defaultValue={date ?? today} /></label>
          <button className={styles.primary} type="submit" disabled={busy}>{saved ? "Reschedule / save" : "Schedule follow-up"}</button>
        </form>
      )}
      {saved ? <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => void run("SET_NEXT_ACTION", { nextActionAt: null, expectedNextActionAt: saved, resolution: "COMPLETE" })}>Mark follow-up complete</button>
        <button type="button" disabled={busy} onClick={() => void run("SET_NEXT_ACTION", { nextActionAt: null, expectedNextActionAt: saved, resolution: "CANCEL" })}>Remove follow-up</button>
      </div> : null}
      <small>Internal reminder only; no call, text or payment is initiated. Existing contact restrictions still apply.</small>
    </section>
  );
}
