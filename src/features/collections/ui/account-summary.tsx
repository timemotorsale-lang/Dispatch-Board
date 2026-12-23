import { formatDay } from "../domain/account-ref";
import { formatCents, parseBusinessDate } from "../domain/money-dates";
import { STATUS_LABELS, type AccountStatus } from "../domain/status";
import type { AccountDetail } from "./account-workspace";
import type { getAccountLedger } from "../server/ledger-service";
import { label } from "./client-api";
import styles from "./collections.module.css";
import workbench from "./account-workbench.module.css";

const INSURANCE_TONE: Record<string, string> = { VERIFIED: "chipGood", EXPIRING_SOON: "chipWarn", EXPIRED: "chipDanger", MISSING: "chipDanger", NOT_STARTED: "chipWarn" };

/** Never substitute local defaults or shadow balances for missing imported financial evidence. */
export function AccountSummary({ d, ledger, onOpenLedger, onOpenPayment }: { d: AccountDetail; ledger?: Awaited<ReturnType<typeof getAccountLedger>>; onOpenLedger?: () => void; onOpenPayment?: (id: string) => void }) {
  const a = d.account, s = d.snapshot;
  const verifiedDate = ledger?.readiness?.ready && ledger.contract ? parseBusinessDate(ledger.contract.contractDate) : null;
  const originationDate = verifiedDate ?? parseBusinessDate(a.contractDate);
  const dpd = typeof s?.daysPastDue === "number" && Number.isSafeInteger(s.daysPastDue) && s.daysPastDue >= 0 ? s.daysPastDue : null;
  const insurance = d.insurance?.effectiveStatus ?? d.insurance?.status ?? "NONE";
  const insuranceLabel = insurance === "NONE" ? "Not on file" : insurance === "UNKNOWN" ? "Not verified" : insurance === "NOT_STARTED" ? "Not yet effective" : label(insurance);
  const paymentState = typeof dpd === "number" ? dpd > 0 ? `${dpd} days late` : "Current" : "Not reported";
  return <section className={workbench.summaryStrip} aria-label="Account summary">
    <div className={workbench.metrics}>
      <div><span>Origination date</span><strong title={verifiedDate ? "Verified servicing contract date" : originationDate ? "Account record date; signed contract not verified" : undefined}>{originationDate ? formatDay(originationDate) : "Not on file"}</strong></div>
      <div><span>Account status</span><strong>{STATUS_LABELS[a.status as AccountStatus] ?? a.status ?? "Unknown"}</strong></div>
      <div><span>Payment status</span><strong><span className={`${styles.chip} ${typeof dpd !== "number" ? styles.chipNeutral : dpd >= 30 ? styles.chipDanger : dpd > 0 ? styles.chipWarn : styles.chipGood}`}>{paymentState}</span></strong></div>
      <div className={workbench.amountDue}><span>Amount due</span><strong>{formatCents(s?.amountDueCents)}</strong></div>
      <div><span>Remaining balance</span><strong>{formatCents(s?.totalBalanceCents)}</strong></div>
      <div><span>Due date</span><strong>{formatDay(s?.paymentDueDate)}</strong></div>
      <div><span>Last payment</span>{ledger?.lastPayment ? <>
        {ledger.lastPayment.kind === "receipt" ?
          <a className={workbench.lastPaymentLink} href={`/api/collections/accounts/${encodeURIComponent(a.id)}/payment-acknowledgment?reportedPaymentId=${encodeURIComponent(ledger.lastPayment.id)}`} target="_blank" rel="noopener" aria-label={`Open last payment receipt, ${formatDay(ledger.lastPayment.date)}, ${formatCents(ledger.lastPayment.amountCents)}`}><strong>{formatDay(ledger.lastPayment.date)}</strong><strong>{formatCents(ledger.lastPayment.amountCents)}</strong></a> :
          <button type="button" className={workbench.lastPaymentLink} onClick={() => onOpenPayment?.(ledger.lastPayment!.id)} aria-label={`Open last payment ledger entry, ${formatDay(ledger.lastPayment.date)}, ${formatCents(ledger.lastPayment.amountCents)}`}><strong>{formatDay(ledger.lastPayment.date)}</strong><strong>{formatCents(ledger.lastPayment.amountCents)}</strong></button>}
        <small>{ledger.lastPayment.label}</small>
      </> : <strong>Not available</strong>}</div>
      <div><span>Calculated past due</span><strong>{ledger?.contract ? formatCents(ledger.state.pastDueCents) : "Not verified"}</strong></div>
      <div><span>AutoPay</span><strong>{s?.dmsAutopayStatus ? label(s.dmsAutopayStatus) : "Not reported"}</strong></div>
      <div><span>Insurance</span><strong><span className={`${styles.chip} ${styles[INSURANCE_TONE[insurance]] ?? styles.chipNeutral}`}>{insuranceLabel}</span></strong>{d.insurance?.expirationDate && <small>Expires {formatDay(d.insurance.expirationDate)}</small>}</div>
    </div>
    <div className={workbench.summaryMeta}>
      <span>{s?.asOfDate ? `Payment report as of ${formatDay(s.asOfDate)} · Balance is not payoff` : s ? "Report date unavailable · Balance is not payoff" : "No imported data"}{ledger?.contract ? ` · Local calculation as of ${formatDay(ledger.state.asOf)}` : ""}</span>
      {ledger && <span className={workbench.ledgerAction}>{!ledger.contract ? "Contract required" : ledger.state.warnings.length ? "Ledger exceptions need review" : null}{onOpenLedger && <button type="button" className={styles.linkButton} onClick={onOpenLedger}>{ledger.contract ? "Review ledger" : ledger.canPost ? "Set up contract" : "Contract requirements"}</button>}</span>}
    </div>
  </section>;
}

/** Keep independently calculated amounts separate from imported balances and payment demands. */
export function ServicingLedgerSummary({ ledger: l, onOpen }: { ledger: Awaited<ReturnType<typeof getAccountLedger>>; onOpen: () => void }) {
  return <section className={styles.strip} aria-label="Independent servicing ledger summary" style={{ marginTop: 8 }}>
    <div><strong>Servicing ledger</strong><small className={styles.stripLabel}>{l.contract ? `Calculated as of ${formatDay(l.state.asOf)} · not a payoff quote` : "Contract required"}</small>{l.contract && l.state.warnings.length > 0 && <small className={styles.reasonWarn}>Ledger exceptions need review</small>}</div>
    <div><span className={styles.stripLabel}>Calculated balance</span><strong>{formatCents(l.contract ? l.state.totalBalanceCents : null)}</strong></div>
    <div><span className={styles.stripLabel}>Calculated due</span><strong>{formatCents(l.contract ? l.state.amountDueCents : null)}</strong></div>
    <div><span className={styles.stripLabel}>Calculated past due</span><strong>{formatCents(l.contract ? l.state.pastDueCents : null)}</strong></div>
    <div><button type="button" onClick={onOpen}>{l.contract ? "Open ledger" : l.canPost ? "Set up contract" : "Contract requirements"}</button></div>
  </section>;
}
