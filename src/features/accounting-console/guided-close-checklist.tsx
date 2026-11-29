"use client";

import { useState } from "react";
import { closeReviewTasks, type CloseTask, type guidedCloseStatus } from "@/lib/accounting-console/guided-close";
import styles from "./accounting-console.module.css";

type Status = ReturnType<typeof guidedCloseStatus>;
type Save = (body: Record<string, unknown> & { action: string }, success: string) => Promise<boolean>;
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (value?: number | null) => value === undefined || value === null ? "Not available" : dollars.format(value / 100);
const when = (value: string) => new Date(value).toLocaleString("en-US", { timeZone: "America/Chicago" });

export function GuidedCloseChecklist({ month, status, signedCount, accountCount, disabled, canReview, save, openBank, openReport, openPurchases, openSales }: {
  month: string; status: Status; signedCount: number; accountCount: number; disabled: boolean; canReview: boolean; save: Save;
  openSales: () => void;
  openPurchases: (destination: "bills" | "inventory-purchases") => void;
  openBank: () => void; openReport: (report: "trial" | "position" | "profit" | "locks") => void;
}) {
  const [editing, setEditing] = useState<CloseTask | "sign" | "reopen" | null>(null);
  const [text, setText] = useState("");
  const editingField = (item: typeof editing, value = "") => { setText(value); setEditing(item); };
  const completed = status.tasks.length - status.missingTasks.length;
  const bankLabel = status.banksReady ? "Verified" : "Needs attention";
  const activeLabel = status.stale ? "Bank evidence changed" : status.active ? "Signed off" : status.ready ? "Ready for reviewer" : "Waiting on checklist";
  const submit = async (fields: Parameters<Save>[0], success: string) => {
    if (await save({ ...fields, month }, success)) editingField(null);
  };
  return <>
    <p>{completed} of {status.tasks.length} evidence reviews recorded. Bank and card sign-off is verified separately.</p>
    {!status.valid && <p className={styles.hint}>Select a finished month from December 2025 onward to record review evidence or sign off.</p>}
    <div className={styles.records}>
      <article className={styles.record}>
        <div className={styles.rowHead}>
          <div><h3>Bank &amp; cards</h3>
            <p>{signedCount} of {accountCount} account periods signed off. {status.banksReady ? "Opening balances and carryover verified." : accountCount && signedCount === accountCount ? "Opening evidence or carryover still needs review." : "Work the first open account."}</p>
          </div>
          <span className={styles.badge} data-tone={status.banksReady ? "good" : "warn"}>{bankLabel}</span>
          <button className={styles.button} type="button" onClick={openBank}>{status.banksReady ? "View bank evidence" : "Review bank & cards"}</button>
        </div>
      </article>
      {status.tasks.map(task => {
        const saved = status.record?.tasks[task];
        return <article key={task} id={"close-review-" + task} tabIndex={-1} className={styles.record}>
          <div className={styles.rowHead}>
            <div><h3>{closeReviewTasks[task].label}</h3>
              <p>{saved ? saved.reference : "Compare the period’s supporting records with the books."}</p>
            </div>
            <span className={styles.badge} data-tone={saved ? "good" : "warn"}>{saved ? "Evidence recorded" : "Review needed"}</span>
            {status.valid && !status.active && editing !== task && <button className={styles.button} type="button" disabled={disabled}
              onClick={() => editingField(task, saved?.reference)}>{saved ? "Update evidence" : "Record evidence"}</button>}
          </div>
          {task === "receivables" && status.valid && <button className={styles.button} type="button" onClick={openSales}>Review sales balances through cutoff</button>}
          {task === "payables" && status.valid && <button className={styles.button} type="button" onClick={() => openPurchases("bills")}>Review bills through cutoff</button>}
          {task === "vehicles" && status.valid && <button className={styles.button} type="button" onClick={() => openPurchases("inventory-purchases")}>Review inventory purchases</button>}
          {editing === task && !status.active && <form className={styles.inlineForm} aria-label={closeReviewTasks[task].label + " evidence"} onSubmit={event => {
            event.preventDefault();
            void submit({ action: "CLOSE_REVIEW_EVIDENCE", task, reference: text }, "Close evidence saved.");
          }}>
            <p>{closeReviewTasks[task].hint}</p>
            <label>Supporting report or worksheet reference<input required value={text} minLength={4} maxLength={250} onChange={event => setText(event.target.value)} /></label>
            <button type="submit" className={styles.primary} disabled={disabled || text.trim().length < 4}>Save evidence</button>
            <button className={styles.button} type="button" onClick={() => editingField(null)}>Cancel</button>
          </form>}
          {saved && <details><summary>Evidence details</summary><p>Recorded {when(saved.at)} Central · {saved.actor}</p><p>{closeReviewTasks[task].hint}</p></details>}
        </article>;
      })}
      <article className={styles.record}>
        <div className={styles.rowHead}>
          <div><h3>Final review</h3>
            <p>{status.active ? status.stale ? "A bank sign-off was reopened or replaced. Reopen this checklist to review the updated evidence." : status.active.reference
              : status.ready ? "Review the official balance sheet, profit and loss, and cash flow. Record the report set used for sign-off." : "Finish bank verification and record the remaining evidence first."}</p>
          </div>
          <span className={styles.badge} data-tone={status.active && !status.stale ? "good" : "warn"}>{activeLabel}</span>
          {canReview && status.ready && editing !== "sign" && <button type="button" className={styles.primary} disabled={disabled} onClick={() => editingField("sign")}>Sign off checklist</button>}
          {canReview && status.active && editing !== "reopen" && <button type="button" className={styles.button} disabled={disabled} onClick={() => editingField("reopen")}>Reopen checklist</button>}
        </div>
        {!canReview && status.ready && <p>An accounting reviewer signs off on the completed checklist.</p>}
        {canReview && editing === "sign" && status.ready && <form className={styles.inlineForm} onSubmit={event => {
          event.preventDefault();
          void submit({ action: "CLOSE_REVIEW_SIGN", reference: text }, "Close checklist signed off.");
        }}>
          <label>Final financial reports reference<input required minLength={4} maxLength={250} value={text} onChange={event => setText(event.target.value)} /></label>
          <button type="submit" className={styles.primary} disabled={disabled || text.trim().length < 4}>Confirm sign-off</button>
          <button type="button" className={styles.button} onClick={() => editingField(null)}>Cancel</button>
        </form>}
        {canReview && editing === "reopen" && status.active && <form className={styles.inlineForm} onSubmit={event => {
          event.preventDefault();
          void submit({ action: "CLOSE_REVIEW_REOPEN", reason: text }, "Checklist reopened. Prior sign-off stays in history.");
        }}>
          <label>Reason for reopening checklist<input required minLength={12} maxLength={250} value={text} onChange={event => setText(event.target.value)} /></label>
          <button type="submit" className={styles.primary} disabled={disabled || text.trim().length < 12}>Confirm checklist reopen</button>
          <button type="button" className={styles.button} onClick={() => editingField(null)}>Cancel</button>
        </form>}
        {status.valid && <details>
          <summary>Preview reports and period lock</summary>
          <p>These reports show the preview ledger only. Use the official Wave reports for company sign-off. The preview lock is separate and does not lock Wave.</p>
          <div className={styles.actions}>
            <button type="button" className={styles.button} onClick={() => openReport("trial")}>Trial balance preview</button>
            <button type="button" className={styles.button} onClick={() => openReport("position")}>Balance sheet preview</button>
            <button type="button" className={styles.button} onClick={() => openReport("profit")}>Profit &amp; loss preview</button>
            <button type="button" className={styles.button} onClick={() => openReport("locks")}>Open preview ledger lock</button>
          </div>
        </details>}
        {!!status.record?.signoffs.length && <details>
          <summary>Checklist sign-off history</summary>
          {status.record.signoffs.map((record, index) => <div key={index} className={styles.record}>
            <h4>{record.reopened ? "Reopened" : "Signed off"} · {when(record.at)} Central</h4>
            <p>{record.reference} · {record.actor}</p>
            {record.reopened && <p>Reopened by {record.reopened.actor} · {when(record.reopened.at)} Central · {record.reopened.reason}</p>}
            <ul>{status.tasks.map(task => {
              const evidence = record.tasks[task];
              return evidence && <li key={task}>{closeReviewTasks[task].label} · {evidence.reference} · {evidence.actor} · {when(evidence.at)} Central</li>;
            })}</ul>
            <ul>{record.accounts.map(account => <li key={account.accountId}>{account.accountName} · {money(account.statementEnding)}
              <details><summary>Source references</summary>
                <p>Statement {money(account.statementOpening)} opening · {money(account.statementEnding)} ending</p>
                <p>Wave {money(account.waveOpening)} opening · {money(account.waveEnding)} ending · {money(account.difference)} unexplained difference</p>
                {account.signedAt && <p>Account signed off {when(account.signedAt)} Central · {account.signedBy}</p>}
                <p>Sign-off {account.closeId} · Statement {account.bankBatchId} · Wave report {account.waveBatchId}</p>
              </details>
            </li>)}</ul>
          </div>)}
        </details>}
      </article>
    </div>
  </>;
}
