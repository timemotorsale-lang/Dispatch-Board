"use client";

import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { chicagoToday, formatCents } from "../domain/money-dates";
import { contactRequestId, formValues, useAccountAction, type AccountDetail } from "./account-workspace";
import { PAYMENT_SHEETS, type PaymentSheet } from "./account-views";
import { label } from "./client-api";
import styles from "./collections.module.css";
import paymentStyles from "./account-payment.module.css";
import { formatDay } from "../domain/account-ref";
import { PaymentPostingPanel, printHref, type ReceivablePayment } from "./payment-posting-panel";
import type { getAccountLedger } from "../server/ledger-service";

import { PAYMENT_TENDERS, isPaymentTender } from "../domain/payment-posting";

const subscribeToHydration = () => () => {};

function importedMoney(cents: number | null | undefined) {
  return cents == null ? "Not available" : formatCents(cents);
}

function importedComponent(cents: number | null | undefined) {
  // The existing import normalizes absent optional component columns to zero.
  return cents === 0 ? "$0.00 / not supplied" : importedMoney(cents);
}

function ImportedPaymentContext({ d }: { d: AccountDetail }) {
  const s = d.snapshot;
  return (
    <aside className={paymentStyles.context} aria-label="Imported financial context">
      <h3>Imported financial context</h3>
      {!s ? <p className={styles.muted}>No imported financial snapshot is available.</p> : <>
        <p className={paymentStyles.source}>source system · as of {formatDay(s.asOfDate)}</p>
        {d.account.missingFromImportAt ? <p className={styles.warning}>Account missing from latest import. Values below are from its last available snapshot.</p> : null}
        <dl className={paymentStyles.summary}>
          <div><dt>Amount due</dt><dd>{importedMoney(s.amountDueCents)}</dd></div>
          <div><dt>Due date</dt><dd>{s.paymentDueDate ? formatDay(s.paymentDueDate) : "Not available"}</dd></div>
          <div><dt>Scheduled payment</dt><dd>{importedMoney(s.paymentAmountCents)}</dd></div>
          <div><dt>Total balance</dt><dd>{importedMoney(s.totalBalanceCents)}</dd></div>
        </dl>
        <h4>Imported balance breakdown</h4>
        <dl className={paymentStyles.breakdown}>
          {([["Principal", s.principalCents], ["Down payment", s.downCents], ["Interest", s.interestCents], ["Late fees", s.lateCents], ["Other fees", s.otherCents], ["Side note", s.sideNoteCents], ["Credits", s.creditCents]] as [string, number | null | undefined][]).map(([title, cents]) => (
            <div key={title}><dt>{title}</dt><dd>{importedComponent(cents)}</dd></div>
          ))}
        </dl>
        <p className={paymentStyles.source}>Imported balance components, not allocations or amounts due by component.</p>
      </>}
    </aside>
  );
}

export function PromisesPanel({ d, sheet, onSheetChange, extensions, ledger, onSetup }: { d: AccountDetail; sheet: PaymentSheet; onSheetChange: (sheet: PaymentSheet) => void; extensions: ReactNode; ledger?: Awaited<ReturnType<typeof getAccountLedger>>; onSetup?: () => void }) {
  const { busy, run, feedback } = useAccountAction(d.account.id);
  const frozen = d.activeFlags.some((f: { type: string }) => f.type === "BANKRUPTCY");
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const [received, setReceived] = useState(true);
  const [tender, setTender] = useState("");
  const [lastReceipt, setLastReceipt] = useState<{ id: string; number: string | null } | null>(null);
  const receiptRequest = useRef<string | null>(null);
  const receiptPending = useRef(false);
  const [rows, setRows] = useState([{ date: "", amount: "" }, { date: "", amount: "" }]);
  const activePlan = d.plans.find((p: { status: string }) => p.status === "ACTIVE");
  const total = rows.reduce((sum, row) => sum + (Number(row.amount.replace(/[$,]/g, "")) || 0), 0);

  return (
    <section id="promise" className={styles.paymentWorkbook} aria-label="Promises and payments">
      <div role="tablist" aria-label="Payment actions" className={styles.paymentSheets}>
        {PAYMENT_SHEETS.map(([key, title], index) => (
          <button type="button" key={key} id={`payment-sheet-${key}`} role="tab" aria-selected={sheet === key} aria-controls={`payment-page-${key}`} tabIndex={sheet === key ? 0 : -1} onClick={() => onSheetChange(key)} onKeyDown={event => {
            const next = event.key === "ArrowRight" ? (index + 1) % PAYMENT_SHEETS.length : event.key === "ArrowLeft" ? (index + PAYMENT_SHEETS.length - 1) % PAYMENT_SHEETS.length : event.key === "Home" ? 0 : event.key === "End" ? PAYMENT_SHEETS.length - 1 : -1;
            if (next < 0) return;
            event.preventDefault();
            const nextKey = PAYMENT_SHEETS[next][0];
            onSheetChange(nextKey);
            document.getElementById(`payment-sheet-${nextKey}`)?.focus();
          }}>{title}{key === "promise" && d.openPromises.length ? <span className={styles.count}>{d.openPromises.length}</span> : null}{key === "plan" && activePlan ? <span className={styles.count}>1 active</span> : null}</button>
        ))}
      </div>
      <div className={styles.paymentWorkbookBody}>
      {feedback}
      {frozen ? <p className={styles.freeze}>Bankruptcy freeze: don&apos;t make collection arrangements on this account.</p> : null}

      <div role="tabpanel" id="payment-page-promise" aria-labelledby="payment-sheet-promise" hidden={sheet !== "promise"}>
      <h3>Open promises</h3>
      {d.openPromises.length === 0 ? <p className={styles.muted}>No open promises.</p> : (
        <ul className={styles.timeline}>
          {d.openPromises.map((p: { id: string; amountCents: number; date: string; source: string; planId: string | null }) => (
            <li key={p.id}>
              <strong>{formatCents(p.amountCents)}</strong> on {formatDay(p.date)} {p.source === "IMPORTED_FROM_DMS" ? <span className={styles.badge}>from the source system</span> : p.planId ? <span className={styles.badge}>plan payment</span> : null}
              {!p.planId ? (
                <details className={styles.paymentCancel}><summary>Cancel promise</summary><form className={styles.actions} onSubmit={event => void run("CANCEL_PROMISE", { promiseId: p.id, ...formValues(event) })}>
                  <label className={styles.srOnly} htmlFor={`cancel-${p.id}`}>Reason for cancelling</label>
                  <input id={`cancel-${p.id}`} name="reason" placeholder="Reason to cancel" minLength={5} required />
                  <button disabled={busy}>Cancel promise</button>
                </form></details>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {!frozen ? (
        <>
          <h3>Record a promise</h3>
          <form className={styles.form} onSubmit={event => { const form = event.currentTarget; void run("RECORD_PROMISE", formValues(event), () => form.reset()); }}>
            <label>Amount ($)<input name="amount" inputMode="decimal" required placeholder="200.00" /></label>
            <label>Promised date<input type="date" name="promisedDate" required /></label>
            <label className={styles.wide}>Notes<input name="notes" placeholder="What did they say?" /></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy}>Save promise</button></div>
          </form>
        </>
      ) : null}
      </div>
      <div role="tabpanel" id="payment-page-plan" aria-labelledby="payment-sheet-plan" hidden={sheet !== "plan"}>
      {!frozen ? (
        <>
          <h3>{activePlan ? "Replace the payment plan" : "Create a payment plan"}</h3>
          {activePlan ? <p className={styles.muted}>Saving a new plan replaces the current one ({formatCents(activePlan.totalCatchUpCents)} in {activePlan.installments.length} payments).</p> : null}
          <form className={styles.form} onSubmit={event => { const v = formValues(event); void run("CREATE_PLAN", { reason: v.reason, installments: rows }, () => setRows([{ date: "", amount: "" }, { date: "", amount: "" }])); }}>
            {rows.map((row, i) => (
              <fieldset key={i} className={`${styles.wide} ${styles.paymentInstallment}`}>
                <legend className={styles.srOnly}>Payment {i + 1}</legend>
                <label>Payment {i + 1} date<input type="date" value={row.date} onChange={e => setRows(r => r.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))} required /></label>
                <label>Amount ($)<input inputMode="decimal" value={row.amount} onChange={e => setRows(r => r.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} required /></label>
                <button type="button" disabled={rows.length <= 2} onClick={() => setRows(r => r.filter((_, j) => j !== i))} aria-label={`Remove payment ${i + 1}`}>Remove</button>
              </fieldset>
            ))}
            <div className={`${styles.actions} ${styles.wide}`}><button type="button" onClick={() => setRows(r => [...r, { date: "", amount: "" }])} disabled={rows.length >= 52}>Add payment</button><span>Total: ${total.toFixed(2)}</span></div>
            <label className={styles.wide}>Reason for the plan<input name="reason" required minLength={5} /></label>
            <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy}>Save plan</button></div>
          </form>
        </>
      ) : null}

      {d.plans.length ? (
        <>
          <h3>Plans</h3>
          {d.plans.map((plan: { id: string; status: string; reason: string; totalCatchUpCents: number; installments: Array<{ id: string; number: number; amountCents: number; date: string; status: string }> }) => (
            <div key={plan.id} className={styles.card}>
              <p><strong>{label(plan.status)}</strong> · {formatCents(plan.totalCatchUpCents)} · {plan.reason}</p>
              <ul>{plan.installments.map(i => <li key={i.id}>#{i.number}: {formatCents(i.amountCents)} on {formatDay(i.date)} · {label(i.status)}</li>)}</ul>
              {plan.status === "ACTIVE" ? (
                <details className={styles.paymentCancel}><summary>Cancel plan</summary><form className={styles.actions} onSubmit={event => void run("CANCEL_PLAN", { planId: plan.id, ...formValues(event) })}>
                  <label className={styles.srOnly} htmlFor={`plan-${plan.id}`}>Reason for cancelling the plan</label>
                  <input id={`plan-${plan.id}`} name="reason" placeholder="Reason to cancel" minLength={5} required />
                  <button disabled={busy}>Cancel plan</button>
                </form></details>
              ) : null}
            </div>
          ))}
        </>
      ) : null}
      </div>

      <div role="tabpanel" id="payment-page-payment" aria-labelledby="payment-sheet-payment" hidden={sheet !== "payment"}>
      <div className={paymentStyles.workspace}>
      <div className={paymentStyles.entry}>
      <h3>Record payment</h3>
      <p className={paymentStyles.source}>Record funds received immediately. Apply credit separately to the verified servicing balance.</p>
      <form method="post" className={`${styles.form} ${paymentStyles.form}`} onSubmit={async event => {
        const form = event.currentTarget, values = formValues(event);
        if (receiptPending.current) return;
        receiptPending.current = true;
        try {
          receiptRequest.current ??= contactRequestId();
          const result = await run("REPORT_PAYMENT", { ...values, received, requestId: receiptRequest.current });
          if (result) { if (received && result.reportedPaymentId) setLastReceipt({ id: result.reportedPaymentId, number: result.receiptNumber ?? null }); receiptRequest.current = null; form.reset(); setTender(""); }
        } finally { receiptPending.current = false; }
      }}>
        <fieldset disabled={!hydrated} style={{ display: "contents" }}>
        <label>Amount ($)<input name="amount" inputMode="decimal" required /></label>
        <label>Payment method<select name="paymentMethod" required value={tender} onChange={event => setTender(event.target.value)}><option value="" disabled>Select method</option>{Object.entries(PAYMENT_TENDERS).map(([key,t]) => <option key={key} value={key}>{t.label}</option>)}</select></label>
        <label>Paid on<input type="date" name="paidDate" defaultValue={chicagoToday()} max={chicagoToday()} required /></label>
        {received && <label>Received time (CT, optional)<input type="time" name="receivedTime" /></label>}
        <label>External confirmation # (optional)<input name="referenceNumber" maxLength={80} autoComplete="off" /></label>
        <small className={styles.wide}>Receipt number generated automatically. For payments received now, leave time blank. Do not enter card numbers.</small>
        <label className={styles.wide}>Notes (optional)<input name="notes" maxLength={500} /></label>
        <label className={styles.wide}><input type="checkbox" checked={received} onChange={event => setReceived(event.target.checked)} /> Funds received (uncheck for customer-reported payment only)</label>
        <div className={`${styles.actions} ${styles.wide}`}><button className={styles.primary} disabled={busy || !hydrated}>{received ? "Record received payment" : "Save reported payment"}</button></div>
        </fieldset>
      </form>
      {lastReceipt && <p className={styles.notice} role="status">Payment received. {lastReceipt.number && <>Receipt {lastReceipt.number}. </>}<a href={`/api/collections/accounts/${encodeURIComponent(d.account.id)}/payment-acknowledgment?reportedPaymentId=${encodeURIComponent(lastReceipt.id)}`} target="_blank" rel="noopener">Print receipt</a></p>}
      <details open={ledger?.readiness?.ready ? true : undefined}>
        <summary>Apply payment to balance</summary>
        <PaymentPostingPanel accountId={d.account.id} ledger={ledger} onSetup={onSetup} receipts={d.reportedPayments} />
      </details>
      </div>
      <ImportedPaymentContext d={d} />
      </div>
      <h3>Recent payments</h3>
      <p className={paymentStyles.source}>Received and reported payments are shown separately from ledger application.</p>
      {d.reportedPayments.length ? (
        <div className={styles.tableWrap}>
        <table className={`${styles.table} ${paymentStyles.ledger}`} aria-label="Recent reported payments">
          <thead><tr><th scope="col">Paid on</th><th scope="col">Method</th><th scope="col" className={styles.num}>Amount</th><th scope="col">Receipt / reference</th><th scope="col">Report status</th><th scope="col">Actions</th></tr></thead>
          <tbody>{d.reportedPayments.map((r: ReceivablePayment & { method: string }) => (
            <tr key={r.id}><td>{formatDay(r.paidDate)}</td><td>{isPaymentTender(r.tender) ? PAYMENT_TENDERS[r.tender].label : label(r.method)}</td><td className={styles.num}>{formatCents(r.amountCents)}</td><td>{r.receiptNumber ?? r.referenceNumber ?? "Not on file"}{r.receiptNumber && r.referenceNumber && r.referenceNumber !== r.receiptNumber && !r.referenceNumber.startsWith("CASH-") && <small className={styles.muted}> · {r.referenceNumber}</small>}</td><td><span className={`${styles.badge} ${r.status === "NOT_FOUND" ? styles.badgeBad : r.status === "CONFIRMED_BY_IMPORT" ? styles.badgeGood : r.status === "PENDING_CONFIRMATION" ? styles.badgeWarn : ""}`}>{r.appliedTransactionId ? (ledger?.contract && ledger.transactions.some(t => t.id === r.appliedTransactionId && t.reversed) ? "Reversed" : "Applied to ledger") : r.received ? "Received · " + label(r.status) : label(r.status)}</span></td><td>
              {r.received ? <a href={`/api/collections/accounts/${encodeURIComponent(d.account.id)}/payment-acknowledgment?reportedPaymentId=${encodeURIComponent(r.id)}`} target="_blank" rel="noopener">Print receipt</a> : null}
              {r.appliedTransactionId && <p><a href={printHref(d.account.id, r.appliedTransactionId)} target="_blank" rel="noopener">Ledger evidence</a></p>}
              {!r.appliedTransactionId && (r.status === "PENDING_CONFIRMATION" || r.status === "NOT_FOUND") ? (
                <details className={styles.paymentCancel}><summary>Cancel reported payment</summary><form className={styles.actions} onSubmit={event => void run("CANCEL_REPORTED_PAYMENT", { reportedPaymentId: r.id, ...formValues(event) })}>
                  <label className={styles.srOnly} htmlFor={`rp-${r.id}`}>Reason</label>
                  <input id={`rp-${r.id}`} name="reason" placeholder="Reason to cancel" minLength={5} required /><button disabled={busy}>Cancel</button>
                </form></details>
              ) : "—"}
            </td></tr>
          ))}</tbody>
        </table>
        </div>
      ) : <p className={styles.muted}>No reported payments recorded in this console.</p>}
      </div>
      <div role="tabpanel" id="payment-page-extensions" aria-labelledby="payment-sheet-extensions" hidden={sheet !== "extensions"}>{extensions}</div>
      </div>
    </section>
  );
}
