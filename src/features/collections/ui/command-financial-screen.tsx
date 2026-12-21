import Link from "next/link";
import { FINANCIAL_PERIODS, PAYMENT_GROUPS } from "../domain/command-financial";
import { formatCents } from "../domain/money-dates";
import { withCommandReturn } from "../domain/command-navigation";
import type { getCommandFinancial } from "../server/command-financial-service";
import styles from "./collections.module.css";
import { CommandExportActions } from "./command-export-actions";

type Data = Awaited<ReturnType<typeof getCommandFinancial>>;
const label = (value: string) => value.toLowerCase().replaceAll("_", " ");
function href(data: Data, extra: Record<string, string> = {}) {
  const query = new URLSearchParams({ sheet: data.sheet, period: data.range.period, page: String(data.page), ...(data.range.period === "custom" ? { from: data.range.from, to: data.range.to } : {}), ...(data.sheet === "payments" ? { detail: data.detail } : { staff: data.staff }), ...extra });
  return `/collections?${query}`;
}
function exportFilters(data: Data): Record<string, string> {
  return { period: "custom", from: data.range.from, to: data.range.to, ...(data.sheet === "payments" ? { detail: data.detail } : { staff: data.staff }) };
}
function PageControls({ data }: { data: Data }) {
  return <nav className={styles.actions} aria-label="Report pages" style={{ margin: "8px 0" }}>
    <span className={styles.muted}>{data.resultCount} result{data.resultCount === 1 ? "" : "s"} · Page {data.page} of {data.pages}</span>
    {data.page > 1 && <Link className={styles.button} href={href(data, { page: String(data.page - 1) })}>Previous</Link>}
    {data.page < data.pages && <Link className={styles.button} href={href(data, { page: String(data.page + 1) })}>Next</Link>}
  </nav>;
}
function Filters({ data }: { data: Data }) {
  return <><form action="/collections" className={styles.actions} style={{ margin: "0 0 10px", alignItems: "end" }}>
    <input type="hidden" name="sheet" value={data.sheet} />
    <label>Period<select name="period" defaultValue={data.range.period}>{FINANCIAL_PERIODS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
    <label>Custom from<input type="date" name="from" defaultValue={data.range.from} /></label>
    <label>Custom through<input type="date" name="to" defaultValue={data.range.to} /></label>
    {data.sheet === "payments" ? <label>Evidence<select name="detail" defaultValue={data.detail}><option value="all">All evidence</option>{PAYMENT_GROUPS.map(([group, text]) => <option key={group} value={group}>{text}</option>)}</select></label> : <label>Staff<select name="staff" defaultValue={data.staff}><option value="all">All visible staff</option>{data.collectors.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>}
    <button className={styles.primary} type="submit">Apply</button>
    <span className={styles.muted}>{data.range.from} – {data.range.to} · Chicago business dates</span>
  </form>{data.range.error && <p role="alert" className={styles.warning}>{data.range.error} Today is shown instead.</p>}</>;
}

export function CommandFinancialScreen({ data }: { data: Data }) {
  return <><Filters data={data} />{data.sheet === "payments" ? <Payments data={data} /> : <Performance data={data} /> }</>;
}
function Payments({ data }: { data: Extract<Data, { sheet: "payments" }> }) {
  return <>
    <p className={styles.muted} style={{ margin: "6px 0" }}>The existing financial system remains authoritative during parallel testing. These separate evidence registers may overlap; do not add them together. Imported transaction history is not proof of complete coverage or settlement.</p>
    <section className={styles.card2} aria-labelledby="payment-evidence-h" style={{ marginBottom: 12 }}>
      <div className={styles.cardHead}><h2 id="payment-evidence-h">Payment activity by evidence</h2>{!data.range.error && <CommandExportActions sheet="payments" table="summary" filters={{ ...exportFilters(data), detail: "all" }} label="All evidence summary" />}</div>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th scope="col">Evidence</th><th scope="col" className={styles.num}>Records</th><th scope="col" className={styles.num}>Receipts</th><th scope="col" className={styles.num}>Returns / reversals</th><th scope="col" className={styles.num}>Net recorded</th><th scope="col" className={styles.num}>Reported claims*</th><th scope="col" className={styles.num}>Unresolved claims*</th></tr></thead>
        <tbody>{data.totals.map(row => {
          const ledger = row.group === "history" || row.group === "shadow";
          const money = (value: number, show: boolean) => show && row.count ? formatCents(value) : "—";
          return <tr key={row.group}><th scope="row"><Link href={href(data, { detail: row.group, page: "1" })}>{row.label}</Link></th><td className={styles.num}>{row.count}</td><td className={styles.num}>{money(row.receivedCents, ledger)}</td><td className={styles.num}>{money(row.reversedCents, ledger)}</td><td className={styles.num}>{money(row.netCents, ledger)}</td><td className={styles.num}>{money(row.reportedCents, row.group === "reported")}</td><td className={styles.num}>{money(row.pendingCents, row.group === "reported")}</td></tr>;
        })}<tr><th scope="row">Verified settled cash</th><td colSpan={6}>Not established by these registers. Reconcile independent settlement evidence.</td></tr></tbody>
      </table></div>
      <div className={styles.cardBody}><small>* Customer claims are not receipts, exclude cancelled claims from amounts, and may already correspond to a ledger transaction. Unresolved = pending confirmation or not found.</small></div>
    </section>
    <section className={styles.card2} aria-labelledby="payment-detail-h">
      <div className={styles.cardHead}><h2 id="payment-detail-h">Supporting records</h2>{!data.range.error && <CommandExportActions sheet="payments" table="records" filters={exportFilters(data)} label="Filtered records" />}<Link href={href(data, { detail: "all", page: "1" })}>All evidence</Link></div>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th scope="col">Date</th><th scope="col">Account</th><th scope="col">Evidence</th><th scope="col">Type</th><th scope="col" className={styles.num}>Amount</th><th scope="col">Source / status</th><th scope="col">Exception</th></tr></thead>
        <tbody>{data.rows.map(row => <tr key={`${row.group}:${row.id}`}><td>{row.date}</td><td><Link href={withCommandReturn(row.href, href(data))}>{row.accountName}</Link></td><td>{PAYMENT_GROUPS.find(([group]) => group === row.group)?.[1]}</td><td>{label(row.type)}</td><td className={styles.num}>{row.group === "exceptions" ? "Excluded" : formatCents(row.amountCents)}</td><td>{label(row.status)}{"method" in row && typeof row.method === "string" ? ` · ${label(row.method)}` : ""}</td><td>{row.issue ?? "—"}</td></tr>)}</tbody>
      </table>{!data.rows.length && <p className={styles.empty}>No matching recorded evidence. This is not confirmation of zero payment activity.</p>}</div>
      <div className={styles.cardBody}><PageControls data={data} /></div>
    </section>
    <section className={styles.card2} style={{ marginTop: 12 }} aria-labelledby="payment-support-h"><div className={styles.cardHead}><h2 id="payment-support-h">Verification & supporting workspaces</h2></div><div className={styles.cardBody}>
      <div className={styles.actions}><Link className={styles.button} href="/collections/reconciliation?sheet=postings">Posting verification</Link>{data.isAdmin && <><Link className={styles.button} href={`/collections/daily-close?date=${data.range.to}`}>Shadow daily close</Link><Link className={styles.button} href={`/collections/standalone-close?date=${data.range.to}`}>Standalone cash register</Link><Link className={styles.button} href="/collections/settlement">Deposit reconciliation</Link></>}</div>
      <small>Standalone cash is intentionally separate. Accurate allocation reporting and scheduled-versus-actual collection rates require validated original payment history and schedules; no totals are fabricated from balance snapshots.</small>
    </div></section>
  </>;
}
function Performance({ data }: { data: Extract<Data, { sheet: "performance" }> }) {
  const d = data.totals;
  return <>
    <p className={styles.muted} style={{ margin: "6px 0" }}>{data.isAdmin ? "Department activity on visible accounts." : "Your recorded activity on visible accounts."} Promise results are attributed to the promise taker; they are recorded statuses, not independently verified cash receipts.</p>
    <section className={styles.card2} aria-labelledby="performance-total-h" style={{ marginBottom: 12 }}>
      <div className={styles.cardHead}><h2 id="performance-total-h">Period outcomes</h2>{!data.range.error && <CommandExportActions sheet="performance" table="staff" filters={{ ...exportFilters(data), staff: "all" }} label="All visible staff summary" />}</div>
      <div className={styles.cardBody}><div className={styles.tiles}>{[["Accounts worked", d.accountsWorked], ["Accounts attempted", d.attemptedAccounts], ["Successful account contacts", d.successfulAccounts], ["Promises recorded", d.promisesMade], ["Kept / resolved", d.keepRate === null ? "—" : `${d.keepRate}%`], ["Payment reports", d.paymentReports]].map(([title, count]) => <div className={styles.tile} key={title}><span>{title}</span><strong>{count}</strong></div>)}</div></div>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th scope="col">Staff</th><th scope="col" className={styles.num}>Assigned now</th><th scope="col" className={styles.num}>Worked</th><th scope="col" className={styles.num}>Contact logs</th><th scope="col" className={styles.num}>Successful accounts</th><th scope="col" className={styles.num}>Sent messages</th><th scope="col" className={styles.num}>Promises made</th><th scope="col" className={styles.num}>Promises due</th><th scope="col" className={styles.num}>Kept</th><th scope="col" className={styles.num}>Partial</th><th scope="col" className={styles.num}>Broken</th><th scope="col" className={styles.num}>Payment reports</th></tr></thead>
        <tbody>{data.collectors.map(row => <tr key={row.id}><th scope="row"><Link href={href(data, { staff: row.id, page: "1" })}>{row.name}</Link></th>{[row.assigned, row.accountsWorked, row.attempts, row.successfulAccounts, row.messages, row.promisesMade, row.promisesDue, row.kept, row.partial, row.broken, row.paymentReports].map((count, i) => <td key={i} className={styles.num}>{count}</td>)}</tr>)}</tbody>
      </table>{!data.collectors.length && <p className={styles.empty}>No visible staff activity or current assignments.</p>}</div>
      <div className={styles.cardBody}><small>Worked and successful counts are unique accounts, not unique people. Contact logs and sent messages are separate measures and may overlap. Department unique counts are deduplicated across users. Kept rate excludes open and cancelled promises and uses kept / (kept + partial + broken) resolved within this period.</small></div>
    </section>
    <section className={styles.card2} aria-labelledby="performance-detail-h">
      <div className={styles.cardHead}><h2 id="performance-detail-h">Recorded activity · {data.staff === "all" ? "All visible staff" : data.collectors.find(row => row.id === data.staff)?.name}</h2>{!data.range.error && <CommandExportActions sheet="performance" table="records" filters={exportFilters(data)} label="Filtered activity" />}<Link href={href(data, { staff: "all", page: "1" })}>All visible staff</Link></div>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Date</th><th scope="col">Staff</th><th scope="col">Account</th><th scope="col">Activity</th><th scope="col">Context</th><th scope="col">Outcome</th></tr></thead><tbody>{data.rows.map(row => <tr key={row.id}><td>{row.date}</td><td>{row.staffName}</td><td><Link href={withCommandReturn(row.href, href(data))}>{row.accountName}</Link></td><td>{label(row.kind)}</td><td>{label(row.context)}</td><td>{label(row.outcome)}</td></tr>)}</tbody></table>{!data.rows.length && <p className={styles.empty}>No matching account activity recorded for this period.</p>}</div>
      <div className={styles.cardBody}><PageControls data={data} /><small>Verified financial outcomes remain in payment and reconciliation reports. <Link href="/collections/queue?tab=ALL&dateField=followup&when=before_today">Current overdue follow-ups</Link></small></div>
    </section>
  </>;
}
