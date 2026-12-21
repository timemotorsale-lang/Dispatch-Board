import { formatDay } from "../domain/account-ref";
import { formatCents } from "../domain/money-dates";
import { STATUS_LABELS, type AccountStatus } from "../domain/status";
import type { AccountDetail } from "./account-workspace";
import type { getAccountLedger } from "../server/ledger-service";
import { label } from "./client-api";
import styles from "./collections.module.css";

const INSURANCE_TONE: Record<string, string> = { VERIFIED: "chipGood", EXPIRING_SOON: "chipWarn", EXPIRED: "chipDanger", MISSING: "chipDanger", NOT_STARTED: "chipWarn" };

/** Never substitute local defaults or shadow balances for missing imported financial evidence. */
export function AccountSummary({ d }: { d: AccountDetail }) {
  const a = d.account, s = d.snapshot;
  const dpd = s?.daysPastDue;
  const insurance = d.insurance?.effectiveStatus ?? d.insurance?.status ?? "NONE";
  const insuranceLabel = insurance === "NONE" ? "Not on file" : insurance === "UNKNOWN" ? "Not verified" : insurance === "NOT_STARTED" ? "Not yet effective" : label(insurance);
  const paymentState = typeof dpd === "number" ? dpd > 0 ? `${dpd} days late` : "Current" : "Not reported";
  return <section className={styles.accountMetrics} aria-label="Account summary">
    <div><span>Account status</span><strong>{STATUS_LABELS[a.status as AccountStatus] ?? a.status ?? "Unknown"}</strong><small className={styles.muted}>{a.missingFromImportAt ? "Missing from latest import" : "Servicing status"}</small></div>
    <div><span>Reported payment status</span><strong><span className={`${styles.chip} ${typeof dpd !== "number" ? styles.chipNeutral : dpd >= 30 ? styles.chipDanger : dpd > 0 ? styles.chipWarn : styles.chipGood}`}>{paymentState}</span></strong><small>{s?.asOfDate ? `As of ${formatDay(s.asOfDate)}` : "No imported date"}</small></div>
    <div className={styles.accountDue}><span>Amount due</span><strong>{formatCents(s?.amountDueCents)}</strong><small>{s ? "Imported account report" : "No imported data"}</small></div>
    <div><span>Remaining balance</span><strong>{formatCents(s?.totalBalanceCents)}</strong><small>Imported, not payoff</small></div>
    <div><span>Reported due date</span><strong>{formatDay(s?.paymentDueDate)}</strong><small>{s?.dmsAutopayStatus ? `Autopay: ${label(s.dmsAutopayStatus)}` : "Autopay not reported"}</small></div>
    <div><span>Insurance</span><strong><span className={`${styles.chip} ${styles[INSURANCE_TONE[insurance]] ?? styles.chipNeutral}`}>{insuranceLabel}</span></strong><small>{d.insurance?.expirationDate ? `Expires ${formatDay(d.insurance.expirationDate)}` : "Coverage evidence"}</small></div>
  </section>;
}

/** Keep independently calculated amounts separate from imported balances and payment demands. */
export function ServicingLedgerSummary({ ledger: l, onOpen }: { ledger: Awaited<ReturnType<typeof getAccountLedger>>; onOpen: () => void }) {
  return <section className={styles.strip} aria-label="Independent servicing ledger summary" style={{ marginTop: 8 }}>
    <div><strong>Servicing ledger</strong><small className={styles.stripLabel}>{l.contract ? `Calculated as of ${formatDay(l.state.asOf)} · parallel review, not payoff` : "Contract required"}</small>{l.contract && l.state.warnings.length > 0 && <small className={styles.reasonWarn}>Ledger exceptions need review</small>}</div>
    <div><span className={styles.stripLabel}>Calculated balance</span><strong>{formatCents(l.contract ? l.state.totalBalanceCents : null)}</strong></div>
    <div><span className={styles.stripLabel}>Calculated due</span><strong>{formatCents(l.contract ? l.state.amountDueCents : null)}</strong></div>
    <div><span className={styles.stripLabel}>Calculated past due</span><strong>{formatCents(l.contract ? l.state.pastDueCents : null)}</strong></div>
    <div><button type="button" onClick={onOpen}>{l.contract ? "Open ledger" : l.canPost ? "Set up contract" : "Contract requirements"}</button></div>
  </section>;
}
