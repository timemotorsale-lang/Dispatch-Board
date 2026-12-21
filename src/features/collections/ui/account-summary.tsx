import { formatDay } from "../domain/account-ref";
import { formatCents } from "../domain/money-dates";
import { STATUS_LABELS, type AccountStatus } from "../domain/status";
import type { AccountDetail } from "./account-workspace";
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
    <div className={styles.accountDue}><span>Amount due</span><strong>{formatCents(s?.amountDueCents)}</strong><small>{s ? "DealerCenter" : "No imported data"}</small></div>
    <div><span>Remaining balance</span><strong>{formatCents(s?.totalBalanceCents)}</strong><small>Imported, not payoff</small></div>
    <div><span>Reported due date</span><strong>{formatDay(s?.paymentDueDate)}</strong><small>{s?.dmsAutopayStatus ? `Autopay: ${label(s.dmsAutopayStatus)}` : "Autopay not reported"}</small></div>
    <div><span>Insurance</span><strong><span className={`${styles.chip} ${styles[INSURANCE_TONE[insurance]] ?? styles.chipNeutral}`}>{insuranceLabel}</span></strong><small>{d.insurance?.expirationDate ? `Expires ${formatDay(d.insurance.expirationDate)}` : "Coverage evidence"}</small></div>
  </section>;
}
