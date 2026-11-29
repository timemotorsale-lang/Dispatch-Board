"use client";

import { useMemo, useState } from "react";
import type { AccountingRow, AccountingView } from "@/lib/accounting-console/types";
import { normalTransferDays, possiblePayoutRows, suggestedTransfers, transferCandidates, transferDelay, transferPair } from "@/lib/accounting-console/internal-transfers";
import styles from "./accounting-console.module.css";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
type Mutation = (action: string, fields: Record<string, unknown>, success: string) => Promise<boolean>;

export function TransferWorkbench({ view, canReview, disabled, mutate }: {
  view: AccountingView; canReview: boolean; disabled: boolean; mutate: Mutation;
}) {
  const [month, setMonth] = useState("");
  const [outId, setOut] = useState("");
  const [inId, setIncoming] = useState("");
  const [reference, setReference] = useState("");
  const [reviewException, setReviewException] = useState(false);
  const [reopenId, setReopenId] = useState("");
  const [reason, setReason] = useState("");
  const candidates = useMemo(() => transferCandidates(view).sort((a, b) => b.date.localeCompare(a.date)), [view]);
  const possiblePayouts = useMemo(() => possiblePayoutRows(view), [view]);
  const suggestions = useMemo(() => suggestedTransfers(candidates.filter(row => !possiblePayouts.has(row.id))), [candidates, possiblePayouts]);
  const visible = month ? candidates.filter(row => row.date.startsWith(month)) : candidates;
  const accountName = (accountId: string) => view.accounts.find(account => account.id === accountId)?.name ?? "Account";
  const label = (row: AccountingRow) => accountName(row.accountId) + " · " + row.date + " · " + money.format(row.cents / 100) + " · " + row.description;
  const out = candidates.find(row => row.id === outId);
  const chosenIn = candidates.find(row => row.id === inId);
  const outgoing = (chosenIn ? candidates.filter(row => transferPair(row, chosenIn)) : visible.filter(row => row.cents < 0));
  const incoming = out ? candidates.filter(row => transferPair(out, row)) : visible.filter(row => row.cents > 0);
  const selectedIn = incoming.find(row => row.id === inId);
  const payoutWarning = Boolean(out && selectedIn && (possiblePayouts.has(out.id) || possiblePayouts.has(selectedIn.id)));
  const delayed = Boolean(out && selectedIn && transferDelay(out, selectedIn) > normalTransferDays);
  const exception = payoutWarning || delayed;
  const lock = (row: AccountingRow) => view.closes.find(item => item.status === "CLOSED" && item.accountId === row.accountId && item.from <= row.date && item.to >= row.date);
  const lockedMatches = view.rows.filter(row => (
    (out && transferPair(out, row) && transferDelay(out, row) <= normalTransferDays) ||
    (selectedIn && transferPair(row, selectedIn) && transferDelay(row, selectedIn) <= normalTransferDays)
  ) && lock(row)).slice(0, 4);
  const rowsById = useMemo(() => new Map(view.rows.map(row => [row.id, row])), [view.rows]);
  const saved = (view.transfers ?? []).slice().reverse().filter(transfer => !month || rowsById.get(transfer.outId)?.date.startsWith(month));

  return <>
    <section className={styles.panel} aria-label="Confirm internal transfer">
      <h2>Match money moved between accounts</h2>
      <p>Confirm that both statement rows describe the same movement. Linking them prevents a new income or expense allocation. Reconcile each account to Wave separately.</p>
      <label className={styles.filter}>Statement month<input type="month" value={month} onChange={event => { setMonth(event.target.value); setOut(""); setIncoming(""); setReference(""); setReviewException(false); }} /></label>
      <form className={styles.inlineForm} onSubmit={event => {
        event.preventDefault();
        if (!outId || !inId || reference.trim().length < (exception ? 20 : 8) || (exception && (!canReview || !reviewException))) return;
        void mutate("LINK_TRANSFER", { outId, inId, reference, reviewException }, "Both sides linked. Wave was not changed.").then(done => {
          if (done) { setOut(""); setIncoming(""); setReference(""); setReviewException(false); }
        });
      }}>
        <label>Money out<select aria-label="Money out" required value={outId} onChange={event => { setOut(event.target.value); if (!event.target.value) setIncoming(""); setReference(""); setReviewException(false); }}>
          <option value="">Select outgoing statement row</option>
          {out && !outgoing.slice(0, 100).includes(out) && <option value={out.id}>{label(out)}</option>}
          {outgoing.slice(0, 100).map(row => <option key={row.id} value={row.id}>{label(row)}</option>)}
        </select></label>
        <label>Money in<select aria-label="Money in" required value={inId} onChange={event => { setIncoming(event.target.value); setReference(""); setReviewException(false); }}>
          <option value="">Select matching incoming row</option>
          {selectedIn && !incoming.slice(0, 100).includes(selectedIn) && <option value={selectedIn.id}>{label(selectedIn)}</option>}
          {incoming.slice(0, 100).map(row => <option key={row.id} value={row.id}>{label(row)}</option>)}
        </select></label>
        <label>Transfer evidence reference<input required minLength={exception ? 20 : 8} maxLength={180} value={reference} onChange={event => setReference(event.target.value)} /></label>
        {exception && <div>
          {delayed && <p>These transactions are more than seven days apart.</p>}
          {payoutWarning && <p>Imported processor evidence could explain one of these transactions. Review it before confirming a transfer.</p>}
          {canReview ? <label className={styles.check}><input type="checkbox" checked={reviewException} onChange={event => setReviewException(event.target.checked)} /> I verified this exception against the source records</label>
            : <p>An accounting reviewer must confirm this exception.</p>}
        </div>}
        <button type="submit" className={styles.primary} disabled={disabled || !outId || !inId || reference.trim().length < (exception ? 20 : 8) || (exception && (!canReview || !reviewException))}>Link both sides</button>
      </form>
      {lockedMatches.map(row => {
        const period = lock(row)!;
        return <p key={row.id}>{label(row)} may be the other side, but {period.from} through {period.to} is signed off. Ask a reviewer to reopen that account period if the link needs recording.</p>;
      })}
      {(outgoing.length > 100 || incoming.length > 100) && <p>Showing up to 100 rows per list. Choose a month to narrow the first side, then check its other side.</p>}
      <details>
        <summary>Possible transfers</summary>
        <ul className={styles.lineList}>{suggestions.filter(item => !month || item.out.date.startsWith(month)).slice(0, 25).map(({ out, incoming }) => <li key={out.id}>
          <div><strong>{label(out)}</strong><p>{label(incoming)}</p></div>
          <button type="button" className={styles.button} disabled={disabled} onClick={() => { setOut(out.id); setIncoming(incoming.id); setReference(""); setReviewException(false); }}>Review pair</button>
        </li>)}</ul>
        <p>Suggestions only. Similar amounts can be unrelated. Compare both statements before linking.</p>
      </details>
    </section>
    <section className={styles.panel} aria-label="Internal transfer history">
      <h2>Transfer history</h2>
      {!saved.length && <p>No links recorded for this view.</p>}
      {saved.length > 50 && <p>Showing the most recent 50 links. Choose a month to narrow the list.</p>}
      {saved.slice(0, 50).map(item => {
        const a = rowsById.get(item.outId), b = rowsById.get(item.inId);
        if (!a || !b) return null;
        const periods = [lock(a), lock(b)].filter(period => period !== undefined);
        return <article className={styles.record} key={item.id}>
          <strong>{accountName(a.accountId)} → {accountName(b.accountId)} · {money.format(b.cents / 100)}</strong>
          <p>{a.date} to {b.date} · {item.reference}</p>
          <p>{item.reopenedAt ? "Reopened · " + item.reopenReason : item.reviewedException ? "Linked · reviewer-approved exception" : "Linked"}</p>
          {!item.reopenedAt && !item.reviewedException && (possiblePayouts.has(a.id) || possiblePayouts.has(b.id)) && <p>New processor evidence may explain this payment. A reviewer should check the saved link.</p>}
          {canReview && !item.reopenedAt && periods.map(period => <p key={period.id}>{accountName(period.accountId)} is signed off from {period.from} through {period.to}. Reopen that period before changing the link.</p>)}
          {canReview && !item.reopenedAt && !periods.length && (reopenId === item.id ? <form className={styles.inlineForm} onSubmit={event => {
            event.preventDefault();
            void mutate("REOPEN_TRANSFER", { transferId: item.id, reason }, "Transfer link reopened.").then(done => {
              if (done) { setReason(""); setReopenId(""); }
            });
          }}>
            <label>Reason for reopening transfer<input required value={reason} minLength={8} maxLength={180} onChange={event => setReason(event.target.value)} /></label>
            <button type="submit" className={styles.primary} disabled={disabled}>Confirm reopen transfer</button>
            <button type="button" className={styles.button} onClick={() => { setReopenId(""); setReason(""); }}>Cancel</button>
          </form> : <button type="button" className={styles.button} disabled={disabled} onClick={() => { setReopenId(item.id); setReason(""); }}>Reopen transfer</button>)}
        </article>;
      })}
    </section>
  </>;
}
