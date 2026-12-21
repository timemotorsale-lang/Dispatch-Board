import Link from "next/link";
import { FINANCIAL_PERIODS } from "@/features/collections/domain/command-financial";
import { COLLECTIONS_TIME_ZONE } from "@/features/collections/domain/money-dates";
import { getAssignmentHistory } from "@/features/collections/server/assignment-history";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import styles from "@/features/collections/ui/collections.module.css";

export default async function AssignmentHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("EDIT_SETTINGS");
  const query = await searchParams;
  const value = (key: string) => typeof query[key] === "string" ? query[key] : undefined;
  const data = await getAssignmentHistory(user, { period: value("period") ?? "this_month", from: value("from"), to: value("to"), page: value("page") });
  const href = (page: number) => `/collections/assignment-history?${new URLSearchParams({ period: data.range.period, ...(data.range.period === "custom" ? { from: data.range.from, to: data.range.to } : {}), page: String(page) })}`;
  const date = new Intl.DateTimeFormat("en-US", { timeZone: COLLECTIONS_TIME_ZONE, dateStyle: "medium", timeStyle: "short" });
  return <CollectionsFrame compact section="home" title="Collector assignment history" actions={<><Link className={styles.button} href="/collections?sheet=performance">Staff activity</Link><Link className={styles.button} href="/collections/ownership">Ownership exceptions</Link></>}>
    <section className={styles.card2}>
      <div className={styles.cardBody}>
        <form method="get" className={styles.actions}>
          <label>Period <select name="period" defaultValue={data.range.period}>{FINANCIAL_PERIODS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label>Custom from <input name="from" type="date" defaultValue={value("from") ?? data.range.from} /></label>
          <label>Custom to <input name="to" type="date" defaultValue={value("to") ?? data.range.to} /></label>
          <button type="submit" className={styles.button}>Apply</button>
        </form>
        {data.range.error ? <p role="alert">{data.range.error}</p> : <p>{data.count.toLocaleString()} recorded changes · {data.range.from} to {data.range.to}</p>}
        <p className={styles.muted}>Recorded handoffs only. Initial/imported assignments and earlier unrecorded changes may be missing. Contact activity is attributed to the staff who recorded it, not a reconstructed historical owner.</p>
      </div>
      {!data.range.error && <><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Recorded at (CT)</th><th scope="col">Account</th><th scope="col">Previous collector</th><th scope="col">New collector</th><th scope="col">Changed by</th></tr></thead><tbody>{data.rows.map(row => <tr key={row.id}><td>{date.format(new Date(row.date))}</td><td>{row.account ? <Link href={`/collections/accounts/${encodeURIComponent(row.account.id)}?view=details&sheet=account`}>{row.account.buyerNameRaw}</Link> : "Unknown account"}</td><td>{row.before}</td><td>{row.after}</td><td>{row.changedBy}{row.incomplete && <small> · Incomplete evidence</small>}</td></tr>)}</tbody></table>{!data.rows.length && <p className={styles.empty}>No assignment events recorded in this period.</p>}</div>
      <nav className={styles.actions} aria-label="Assignment history pages"><span>Page {data.page} of {data.pages}</span>{data.page > 1 && <Link className={styles.button} href={href(data.page - 1)}>Previous</Link>}{data.page < data.pages && <Link className={styles.button} href={href(data.page + 1)}>Next</Link>}</nav></>}
    </section>
  </CollectionsFrame>;
}
