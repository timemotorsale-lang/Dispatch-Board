"use client";

import Link from "next/link";
import { useState } from "react";
import { formatCents } from "../domain/money-dates";
import { formatDay } from "../domain/account-ref";
import type { PostingEvidenceKind } from "../domain/posting-evidence";
import type { getPostingQueue, SavedPostingEvidence } from "../server/posting-verification";
import { formValues, useAccountAction } from "./account-workspace";
import { formatWhen, label } from "./client-api";
import styles from "./collections.module.css";

export function PostingEvidenceControl({ accountId, kind, recordId, evidence, canVerify, status, buttonLabel }: {
  accountId: string; kind: PostingEvidenceKind; recordId: string; evidence?: SavedPostingEvidence | null; canVerify: boolean; status: string; buttonLabel?: string;
}) {
  const { busy, run, feedback } = useAccountAction(accountId);
  const review = kind.endsWith("-review");
  const action = kind === "extension" ? "MARK_EXTENSION_APPLIED" : kind === "adjustment" ? "MARK_ADJUSTMENT_POSTED" : "VERIFY_DMS_POSTING";
  const params = kind === "extension" ? { requestId: recordId } : kind === "adjustment" ? { adjustmentId: recordId } : { kind, recordId };
  if (evidence) return <details className={styles.paymentCancel}><summary>{review ? "Manager review recorded (import discrepancy remains)" : "DealerCenter evidence recorded"}</summary>
    <p>Posted {formatDay(evidence.postedDate)} · Reference: {evidence.reference} · Verified {formatWhen(evidence.verifiedAt)}</p>
    <p>{evidence.note}</p>
  </details>;
  if (!canVerify) return <p className={styles.muted}>Waiting for manager to verify in DealerCenter.</p>;
  const approve = status === "APPROVED" && (kind === "extension" || kind === "adjustment");
  return <details className={styles.paymentCancel}><summary>{buttonLabel ?? (review ? "Record DealerCenter review" : approve ? "Confirm actual DealerCenter posting" : "Record posting evidence")}</summary>
    {feedback}
    <form className={styles.form} onSubmit={event => void run(action, { ...params, ...formValues(event) })}>
      <label>Date shown in DealerCenter<input type="date" name="postedDate" required /></label>
      <label>DealerCenter reference<input name="reference" required maxLength={150} placeholder="Transaction or record reference" /></label>
      <label className={styles.wide}>What did you verify?<input name="note" required minLength={5} maxLength={1000} placeholder="Describe the matching entry or record" /></label>
      <label className={styles.wide}><input type="checkbox" name="verified" value="true" required /> I checked the actual entry in DealerCenter.</label>
      <p className={`${styles.wide} ${styles.muted}`}>{review ? "This records your review, not an import match. Resolve the discrepancy in reconciliation using authoritative evidence." : "Do not post twice. This saves evidence only; it does not post a transaction or change the balance."}</p>
      <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy}>{review ? "Save review" : "Save verification"}</button></div>
    </form>
  </details>;
}

type QueueData = Awaited<ReturnType<typeof getPostingQueue>>;
export function PostingQueue({ data }: { data: QueueData }) {
  const [filter, setFilter] = useState<"open" | "reviewed" | "all">("open");
  const [limit, setLimit] = useState(25);
  // A review note does not resolve an import discrepancy. Keep it visible on the open sheet.
  const open = (row: QueueData["rows"][number]) => !row.evidence || row.kind.endsWith("-review");
  const rows = data.rows.filter(row => filter === "all" || (filter === "open" ? open(row) : Boolean(row.evidence)));
  const openCount = data.rows.filter(open).length;
  return <section className={styles.panel} aria-labelledby="posting-queue-heading">
    <h2 id="posting-queue-heading">DealerCenter posting verification</h2>
    <p className={styles.muted}>Review actual entries in DealerCenter. These records are separate from shadow ledger reconciliation and cannot authorize cutover.</p>
    <div className={styles.paymentSheets} role="group" aria-label="Posting verification filter">
      {([["open", `Open / import exceptions (${openCount})`], ["reviewed", "Reviewed"], ["all", "All records"]] as const).map(([key, title]) => <button type="button" key={key} aria-pressed={filter === key} className={filter === key ? styles.chipOn : undefined} onClick={() => { setFilter(key); setLimit(25); }}>{title}</button>)}
    </div>
    {rows.length ? <div className={styles.tableWrap}><table className={styles.table}>
      <thead><tr><th scope="col">Account</th><th scope="col">Entry</th><th scope="col">Status</th><th scope="col">Verification</th></tr></thead>
      <tbody>{rows.slice(0, limit).map(r => {
        const key = r.kind + ":" + r.recordId;
        const payment = r.kind === "payment-review";
        const extensions = r.kind === "extension" || r.kind.startsWith("adjustment");
        const href = `/collections/accounts/${r.accountId}?view=${payment || extensions ? "promises" : "recovery"}&sheet=${payment ? "payment" : extensions ? "extensions" : "chargeoff"}`;
        return <tr key={key}>
          <th scope="row"><Link href={href}>{r.name}</Link>{r.dealNumber ? <div className={styles.muted}>Deal {r.dealNumber}</div> : null}</th>
          <td><strong>{label(r.kind.replaceAll("-", "_"))}</strong>{r.amountCents !== null ? <div>{formatCents(r.amountCents)}</div> : null}<div>{r.description}</div><small>{formatWhen(r.createdAt)}</small></td>
          <td>{label(r.status)}{r.kind.endsWith("-review") ? <p className={styles.warning}>Not corroborated by import</p> : null}</td>
          <td><PostingEvidenceControl accountId={r.accountId} kind={r.kind} recordId={r.recordId} status={r.status} evidence={r.evidence} canVerify={data.canVerify} /></td>
        </tr>;
      })}</tbody>
    </table></div> : <p className={styles.empty}>No records in this view.</p>}
    {rows.length > limit ? <div className={styles.actions}><span>Showing {limit} of {rows.length}</span><button type="button" onClick={() => setLimit(n => n + 25)}>Show 25 more</button></div> : null}
  </section>;
}
