"use client";

import { useRef, useState } from "react";

import { allocationLabel, type Allocation } from "../domain/ledger";
import { chicagoToday, formatCents } from "../domain/money-dates";
import type { getAccountLedger } from "../server/ledger-service";
import { formValues, Panel, useAccountAction, type AccountDetail } from "./account-workspace";
import { label } from "./client-api";
import styles from "./collections.module.css";
import { formatDay } from "../domain/account-ref";

type Ledger = Awaited<ReturnType<typeof getAccountLedger>>;
type PendingRequest = { id: string; date: string; version?: number };
/** Persist only a random operation identity and date, never the payment, memo or customer details. */
function getPendingRequest(key: string, date: string, version?: number): PendingRequest {
  try {
    const stored = localStorage.getItem(key);
    if (stored) {
      const p = JSON.parse(stored) as PendingRequest;
      if (/^[a-f0-9-]{36}$/i.test(p.id) && /^\d{4}-\d{2}-\d{2}$/.test(p.date)) return p;
    }
  } catch { /* Restricted browser storage: preserve in-memory request protection. */ }
  const request = { id: crypto.randomUUID(), date, ...(version !== undefined ? { version } : {}) };
  try { localStorage.setItem(key, JSON.stringify(request)); } catch { /* Browser storage is optional. */ }
  return request;
}
function clearPendingRequest(key: string) {
  try { localStorage.removeItem(key); } catch { /* Browser storage is optional. */ }
}

const TYPES = ["PAYMENT", "LATE_FEE", "FEE", "LATE_FEE_WAIVER", "CREDIT", "ADJUSTMENT", "PAYMENT_REVERSAL", "RETURNED_PAYMENT", "PAYOFF", "SIDE_NOTE_PAYMENT", "REPO_EXPENSE", "SALE_PROCEEDS", "CHARGE_OFF", "RECOVERY", "OPENING_BALANCE"];
const REVERSAL = new Set(["PAYMENT_REVERSAL", "RETURNED_PAYMENT"]);

/** Account page: the shadow servicing ledger (spec 25). Existing financial authority is unchanged during parallel testing. */
export function LedgerPanel({ d, l, part }: { d: AccountDetail; l: Ledger; part: "contract" | "schedule" | "entries" | "post" }) {
  const { busy, run, feedback } = useAccountAction(d.account.id);
  const [type, setType] = useState("PAYMENT");
  const [method, setMethod] = useState("FIXED_PAYMENT");
  const pendingEntry = useRef<PendingRequest | null>(null);
  const pendingSchedule = useRef<PendingRequest | null>(null);
  const entryKey = `collections:entry:${d.account.id}:${l.contract?.id ?? "none"}`;
  const revisionKey = `collections:revision:${d.account.id}:${l.contract?.id ?? "none"}`;
  return (
    <Panel id={"ledger-" + part} title={{ contract: "Contract / balance", schedule: "Payment schedule", entries: "Ledger entries", post: "Record an entry" }[part]} open={false}>
      {feedback}
      <p className={styles.notice}>Official record: <strong>{l.systemOfRecord === "DEALERCENTER" ? "Existing financial system" : "Collections ledger"}</strong>. This is the app&apos;s own calculation, kept alongside so it can be checked against the source report. Recording an entry here does not debit the customer or update the existing system.</p>
      {!l.contract ? (
        l.canPost ? (
          <>
            <p className={styles.muted}>No servicing contract yet. Enter verified signed contract terms below, or import contract history. A manager must record the terms before the schedule and ledger are available.</p>
            <form className={styles.form} onSubmit={event => void run("CREATE_CONTRACT", formValues(event))}>
              <label>How it works<select name="calcMethod" value={method} onChange={e => setMethod(e.target.value)}><option value="FIXED_PAYMENT">Fixed payments (precomputed)</option><option value="SIMPLE_INTEREST">Simple interest (daily)</option></select></label>
              <label>Frequency<select name="frequency"><option value="WEEKLY">Weekly</option><option value="BIWEEKLY">Every 2 weeks</option><option value="SEMIMONTHLY">Twice a month</option><option value="MONTHLY">Monthly</option></select></label>
              <label>Payment amount ($)<input name="paymentAmount" inputMode="decimal" required /></label>
              <label>Number of payments<input name="numberOfPayments" inputMode="numeric" required /></label>
              <label>Contract date<input type="date" name="contractDate" /></label>
              <label>First due date<input type="date" name="firstDueDate" required /></label>
              {method === "FIXED_PAYMENT" ? <label>Total of payments ($, blank = payment × count)<input name="totalOfPayments" inputMode="decimal" /></label> : <>
                <label>Amount financed ($)<input name="amountFinanced" inputMode="decimal" required /></label>
                <label>APR (%)<input name="apr" inputMode="decimal" required /></label>
              </>}
              <label>Side note ($)<input name="sideNote" inputMode="decimal" /></label>
              <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy}>Create servicing contract</button></div>
            </form>
          </>
        ) : <p className={styles.muted}>No servicing contract yet. Ask the Collections manager to record the signed terms before using the ledger or schedule.</p>
      ) : (
        <>
          {part === "contract" ? <>
          <dl className={styles.dl}>
            <dt>Contract</dt><dd>{label(l.contract.calcMethod)} · {l.contract.numberOfPayments} {label(l.contract.frequency).toLowerCase()} payments of {formatCents(l.contract.paymentAmountCents)}{l.contract.aprBasisPoints ? ` · ${(l.contract.aprBasisPoints / 100).toFixed(2)}% APR` : ""} · schedule v{l.scheduleVersion}</dd>
            <dt>Total balance</dt><dd>{formatCents(l.state.totalBalanceCents)}</dd>
            <dt>Past due</dt><dd>{formatCents(l.state.pastDueCents)} · {l.state.daysPastDue} days</dd>
            <dt>Payment due now</dt><dd>{formatCents(l.state.amountDueCents)}{l.state.nextDue ? ` · next #${l.state.nextDue.number} ${formatCents(l.state.nextDue.amountCents)} on ${formatDay(l.state.nextDue.dueDate)}` : ""}</dd>
            <dt>Fees / late fees</dt><dd>{formatCents(l.state.feesCents)} / {formatCents(l.state.lateFeesCents)}</dd>
            {l.contract.calcMethod === "SIMPLE_INTEREST" ? <><dt>Principal / interest to date</dt><dd>{formatCents(l.state.principalCents)} / {formatCents(l.state.accruedInterestCents)}</dd></> : null}
            {l.state.chargedOffCents ? <><dt>Charged off / recovered</dt><dd>{formatCents(l.state.chargedOffCents)} / {formatCents(l.state.recoveredCents)}</dd></> : null}
          </dl>
          {l.state.warnings.map(w => <p key={w} className={styles.warning}>{w}</p>)}
          </> : null}
          {part === "schedule" ? <>
          <div><p>{l.state.installments.length} payments</p>
            <div className={styles.tableWrap}><table className={styles.table}>
              <thead><tr><th scope="col">#</th><th scope="col">Due</th><th scope="col">Amount</th><th scope="col">Paid</th></tr></thead>
              <tbody>{l.state.installments.map(i => <tr key={i.number}><th scope="row">{i.number}</th><td>{formatDay(i.dueDate)}</td><td>{formatCents(i.amountCents)}</td><td>{i.paidCents >= i.amountCents ? `Paid ${i.paidOn ?? ""}` : i.paidCents ? formatCents(i.paidCents) : "—"}</td></tr>)}</tbody>
            </table></div>
          </div>
          <details>
            <summary>Schedule revision history ({l.scheduleHistory.length})</summary>
            <ul className={styles.timeline}>{l.scheduleHistory.map(s => <li key={s.version}><strong>Version {s.version}{s.version === l.scheduleVersion ? " (active)" : ""}</strong> — {formatDay(s.effectiveDate)} · {s.reason}</li>)}</ul>
          </details>
          {l.canPost ? (() => {
            const latest = l.scheduleHistory.at(-1);
            if (!latest) return null;
            const lastPaid = l.state.installments.filter(i => i.paidCents > 0).at(-1)?.number ?? 0;
            const eligible = latest.installments.filter(i => i.number > lastPaid);
            if (!eligible.length || l.state.paidOff || l.state.chargedOffCents > 0) return null;
            return <details><summary>Record approved due-date change</summary>
              <p className={styles.muted}>Record a documented, approved change. This revises the local servicing schedule only. Payment amounts and paid installments are not changed.</p>
              <form className={styles.form} onSubmit={event => {
                const f = event.currentTarget, values = formValues(event);
                if (busy) return;
                const request = pendingSchedule.current ??= getPendingRequest(revisionKey, values.effectiveDate || chicagoToday(), latest.version);
                void run("RESCHEDULE", { ...values, expectedVersion: request.version, effectiveDate: values.effectiveDate || request.date, requestId: request.id }, () => { pendingSchedule.current = null; clearPendingRequest(revisionKey); f.reset(); });
              }}>
                <label>First payment to move<select name="fromInstallment" required>{eligible.map(i => <option key={i.number} value={i.number}>#{i.number} — {formatDay(i.dueDate)}</option>)}</select></label>
                <label>Delay (days)<input name="shiftDays" type="number" min="1" max="366" required /></label>
                <label>Effective date<input type="date" name="effectiveDate" min={latest.effectiveDate} defaultValue={latest.effectiveDate > chicagoToday() ? latest.effectiveDate : chicagoToday()} required /></label>
                <label>Approved change / reference<input name="reason" required minLength={5} /></label>
                <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy}>Save schedule revision</button><button type="button" disabled={busy} onClick={() => { if (window.confirm("Check the revision history first. Start a different schedule request?")) { pendingSchedule.current = null; clearPendingRequest(revisionKey); } }}>Start different revision</button></div>
              </form>
            </details>;
          })() : null}
          </> : null}
          {part === "entries" ? <>
          <h3>Entries (never edited; corrections are reversals)</h3>
          {l.transactions.length ? (
            <ul className={styles.timeline}>
              {l.transactions.map(t => (
                <li key={t.id} style={{ opacity: t.reversed ? 0.55 : 1 }}>
                  <strong>{label(t.type)}</strong> {t.type === "CHARGE_OFF" || REVERSAL.has(t.type) ? "" : formatCents(t.amountCents)} · {formatDay(t.effectiveDate)} · {label(t.source)}{t.reversed ? " · reversed" : ""}{t.referenceNumber ? ` · Ref ${t.referenceNumber}` : ""}{t.memo ? ` · ${t.memo}` : ""}
                  {t.split.length ? <><br /><small>Split: {(t.split as Allocation[]).map(a => `${allocationLabel(a)} ${formatCents(a.amountCents)}`).join(", ")}</small></> : null}
                </li>
              ))}
            </ul>
          ) : <p className={styles.muted}>No entries yet.</p>}
          </> : null}
          {part === "post" ? <>
          {l.canPost ? (
            <form className={styles.form} onSubmit={event => {
              const f = event.currentTarget, values = formValues(event);
              if (busy) return;
              const request = pendingEntry.current ??= getPendingRequest(entryKey, values.effectiveDate || chicagoToday());
              void run("POST_LEDGER_TRANSACTION", { ...values, effectiveDate: values.effectiveDate || request.date, requestId: request.id }, () => { pendingEntry.current = null; clearPendingRequest(entryKey); f.reset(); });
            }}>
              <label>Entry<select name="type" value={type} onChange={e => setType(e.target.value)}>{TYPES.map(t => <option key={t} value={t}>{label(t)}</option>)}</select></label>
              {REVERSAL.has(type) ? (
                <label>Payment to reverse<select name="reversesTransactionId" required>{l.transactions.filter(t => !t.reversed && ["PAYMENT", "PAYOFF", "RECOVERY", "SALE_PROCEEDS", "SIDE_NOTE_PAYMENT", "CREDIT"].includes(t.type)).map(t => <option key={t.id} value={t.id}>{label(t.type)} {formatCents(t.amountCents)} on {t.effectiveDate}</option>)}</select></label>
              ) : type !== "CHARGE_OFF" ? <label>Amount ($){type === "ADJUSTMENT" ? " (minus = reduce)" : ""}<input name="amount" inputMode="decimal" required /></label> : null}
              <label>Effective date<input type="date" name="effectiveDate" /></label>
              <label>Source<select name="source"><option value="MANUAL">Manual</option><option value="CASH_DRAWER">Cash drawer</option><option value="ZELLE">Zelle</option><option value="MONEY_ORDER">Money order</option><option value="PROCESSOR">Processor</option></select></label>
              <label>Source transaction reference (recommended)<input name="referenceNumber" maxLength={80} /></label>
              <label className={styles.wide}>Memo (reason required for reversals, waivers, credits, adjustments, charge-offs)<input name="memo" /></label>
              <div className={`${styles.actions} ${styles.wide}`}><button disabled={busy}>Record in servicing ledger</button><button type="button" disabled={busy} onClick={() => { if (window.confirm("Check the ledger entries first. Start a different request?")) { pendingEntry.current = null; clearPendingRequest(entryKey); } }}>Start different entry</button></div>
              <small className={styles.wide}>If the result is interrupted, retry with the same details. The original request reference is retained on this browser until confirmed.</small>
            </form>
          ) : <p className={styles.muted}>Only authorized staff can post entries.</p>}
          </> : null}
        </>
      )}
    </Panel>
  );
}
