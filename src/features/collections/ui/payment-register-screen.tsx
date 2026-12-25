import Link from "next/link";
import type { PaymentRegisterData, RegisterQuery } from "../server/payment-register";
import { PAYMENT_TENDERS } from "../domain/payment-posting";
import { formatCents } from "../domain/money-dates";
import styles from "./collections.module.css";
import ui from "./payment-register.module.css";

const statusLabels = {
  ALL: "All statuses", RECEIVED: "Received", REPORTED: "Customer report only", VOID: "Void",
  REVIEW: "Evidence needs review", PENDING: "Awaiting application", SOURCE_REVIEW: "Source reconciliation needed",
  APPLIED: "Applied", REVERSED: "Reversed", NOT_APPLICABLE: "—", SETTLEMENT_PENDING: "Awaiting settlement review",
  MATCHED: "Matched settlement", SETTLEMENT_REVIEW: "Settlement needs review", CASH_CLOSE: "Cashier close",
  MANAGER_REVIEW: "Manager review",
} as const;
function statusBadge(status: keyof typeof statusLabels) {
  if (status === "NOT_APPLICABLE") return <span className={styles.muted}>—</span>;
  const tone = ["RECEIVED", "APPLIED", "MATCHED"].includes(status) ? styles.badgeGood :
    ["VOID", "REVERSED", "REVIEW"].includes(status) ? styles.badgeBad :
      ["PENDING", "SOURCE_REVIEW", "SETTLEMENT_PENDING", "SETTLEMENT_REVIEW"].includes(status) ? styles.badgeWarn : "";
  return <span className={`${styles.badge} ${tone}`}>{statusLabels[status]}</span>;
}
const rowsStatus = ["ALL", "RECEIVED", "REPORTED", "VOID", "REVIEW", "PENDING", "SOURCE_REVIEW", "APPLIED", "REVERSED", "SETTLEMENT_PENDING", "MATCHED", "SETTLEMENT_REVIEW"] as const;
function pageHref(query: RegisterQuery, page: number) {
  return "/collections/payments?" + new URLSearchParams({ from: query.from, to: query.to, q: query.q, tender: query.tender, status: query.status, page: String(page) });
}
function time(value: string | null) {
  if (!value) return "Time not recorded";
  const [h, m] = value.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"} CT`;
}
function date(value: string) {
  return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(value + "T00:00:00Z"));
}
type Row = PaymentRegisterData["rows"][number];
function PaymentActions({ row, mayReview }: { row: Row; mayReview: boolean }) {
  const account = "/collections/accounts/" + encodeURIComponent(row.accountId);
  const receipt = "/api/collections/accounts/" + encodeURIComponent(row.accountId) + "/payment-acknowledgment?reportedPaymentId=" + encodeURIComponent(row.id);
  const range = row.settlementRange ?? { from: row.paidDate, to: row.paidDate };
  return <div className={ui.rowActions}>
    {row.receiptNumber && row.applicationStatus !== "REVIEW" && <a href={receipt} target="_blank" rel="noopener noreferrer">{row.receiptStatus === "VOID" ? "Void receipt" : "Receipt"}</a>}
    {row.applicationStatus === "PENDING" && mayReview && <Link href={account + "?view=promises&sheet=payment"}>Apply payment</Link>}
    {(row.applicationStatus === "REVIEW" || row.applicationStatus === "SOURCE_REVIEW" || row.applicationStatus === "REVERSED") && <Link href={account + "?view=ledger"}>Review ledger</Link>}
    {mayReview && ["SETTLEMENT_PENDING", "MATCHED", "SETTLEMENT_REVIEW"].includes(row.settlementStatus) && <Link href={"/collections/settlement?" + new URLSearchParams(range)}>Settlement</Link>}
    {mayReview && row.settlementStatus === "CASH_CLOSE" && <Link href={"/collections/daily-close?date=" + row.paidDate + "&view=receipts"}>Daily close</Link>}
  </div>;
}
export function PaymentRegisterScreen({ data, today }: { data: PaymentRegisterData; today: string }) {
  const { query, rows, total, pageCount, totals, mayReview } = data;
  return <>
    <div className={`${styles.actions} ${styles.muted}`}><span>Receipt and customer-report register. Direct ledger postings and standalone payments are separate.</span>{mayReview && <><Link href="/collections/daily-close?view=receipts">Daily close</Link><Link href="/collections/settlement">Settlement</Link></>}<Link href="/collections/activation">Activation</Link><Link href="/collections/servicing">Servicing ledger</Link></div>
    <form key={pageHref(query, 1)} method="get" action="/collections/payments" className={`${styles.panel} ${ui.filters}`} aria-label="Filter payments">
      <label>From<input type="date" name="from" defaultValue={query.from} max={today} required /></label>
      <label>Through<input type="date" name="to" defaultValue={query.to} max={today} required /></label>
      <label className={ui.search}>Search<input type="search" name="q" defaultValue={query.q} placeholder="Customer, account, receipt, staff" maxLength={120} /></label>
      <label>Method<select name="tender" defaultValue={query.tender}><option value="ALL">All methods</option>{Object.entries(PAYMENT_TENDERS).map(([key, t]) => <option key={key} value={key}>{t.label}</option>)}<option value="LEGACY">Legacy / unspecified</option></select></label>
      <label>Status<select name="status" defaultValue={query.status}>{rowsStatus.filter(s => mayReview || !["SETTLEMENT_PENDING", "MATCHED", "SETTLEMENT_REVIEW"].includes(s)).map(s => <option key={s} value={s}>{statusLabels[s]}</option>)}</select></label>
      <div className={styles.actions}><button className={styles.primary} type="submit">Apply filters</button><Link className={styles.button} href="/collections/payments">Today</Link></div>
    </form>
    {query.invalidRange && <p role="alert" className={styles.modeBanner}>Choose up to seven consecutive dates ending today or earlier. Showing today.</p>}
    {data.settlementUnavailable && <p role="alert" className={styles.modeBanner}>Settlement evidence is unavailable. Review the settlement workspace before relying on any match.</p>}
    <div className={ui.summary} aria-label="Filtered payment totals">
      <div><strong>{formatCents(totals.receivedCents)}</strong><small>Recorded receipts ({totals.receivedCount})</small></div>
      <div><strong>{totals.pendingCount}</strong><small>Application / source review</small></div>
      <div><strong>{totals.reviewCount}</strong><small>Evidence exceptions</small></div>
      <span className={styles.muted}>Gross recorded receipts only; not ledger activity or deposits.</span>
    </div>
    <section className={styles.panel} aria-label="Payment register">
      <div className={`${styles.header} ${ui.listHeader}`}><h2>Payment register</h2><span className={styles.muted}>{total ? `${(query.page - 1) * 40 + 1}–${(query.page - 1) * 40 + rows.length} of ${total}` : "0 records"}</span></div>
      {rows.length ? <div className={styles.tableWrap}>
        <table className={`${styles.table} ${ui.table}`}>
          <thead><tr><th scope="col">Date / time</th><th scope="col">Customer / account</th><th scope="col">Receipt / reference</th><th scope="col">Method / staff</th><th scope="col" className={styles.num}>Amount</th><th scope="col">Receipt</th><th scope="col">Application</th><th scope="col">Settlement</th><th scope="col">Actions</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>
            <td data-label="Date / time">{date(row.paidDate)}<small>{time(row.receivedTime)}</small></td>
            <td data-label="Customer / account"><Link href={`/collections/accounts/${encodeURIComponent(row.accountId)}?view=promises&sheet=payment`}>{row.customer}</Link><small>{row.deal ? `Deal #${row.deal}` : row.externalAccountId || "Account"}</small></td>
            <td data-label="Receipt / reference">{row.receiptNumber ?? row.reference ?? "—"}{row.receiptNumber && row.reference && row.reference !== row.receiptNumber && <small>{row.reference}</small>}</td>
            <td data-label="Method / staff">{row.tender === "LEGACY" ? row.legacyMethod.replaceAll("_", " ").toLowerCase() : PAYMENT_TENDERS[row.tender].label}<small>{row.cashier}</small></td>
            <td data-label="Amount" className={styles.num}><strong>{formatCents(row.amountCents)}</strong></td>
            <td data-label="Receipt">{statusBadge(row.receiptStatus)}</td><td data-label="Application">{statusBadge(row.applicationStatus)}</td>
            <td data-label="Settlement">{statusBadge(row.settlementStatus)}</td><td data-label="Actions"><PaymentActions row={row} mayReview={mayReview} /></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className={styles.empty}>No payment records match these filters.</p>}
      {pageCount > 1 && <nav aria-label="Payment register pages" className={ui.pages}>
        {query.page > 1 && <Link className={styles.button} href={pageHref(query, query.page - 1)}>Previous</Link>}
        <span>Page {query.page} of {pageCount}</span>
        {query.page < pageCount && <Link className={styles.button} href={pageHref(query, query.page + 1)}>Next</Link>}
      </nav>}
    </section>
  </>;
}
