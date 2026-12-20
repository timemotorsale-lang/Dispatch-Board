import Link from "next/link";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getCollectionsPortfolio } from "@/features/collections/server/portfolio-report";
import { PORTFOLIO_FILTERS, type PortfolioFilter, type PortfolioTotals } from "@/features/collections/domain/portfolio-report";
import { formatCents } from "@/features/collections/domain/money-dates";
import { formatDay } from "@/features/collections/domain/account-ref";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import styles from "@/features/collections/ui/collections.module.css";

const labels = { latest: "Latest DealerCenter report", standalone: "Open standalone contracts", prior: "Prior / missing import", exceptions: "Needs review" };
function summary(total: PortfolioTotals, hasSource = true) {
  if (!hasSource) return "No committed report";
  if (total.balanceCents === null) return "Balance unavailable";
  return formatCents(total.balanceCents);
}
function Summary({ title, total, date, active, href, hasSource = true }: { title: string; total: PortfolioTotals; date: string; active: boolean; href: string; hasSource?: boolean }) {
  return <Link href={href} className={`${styles.kpi} ${active ? styles.kpiAccent : styles.kpiWarn}`}>
    <span>{title}</span><strong>{summary(total, hasSource)}</strong>
    <span>{total.count} records · {date}</span><br/>
    <span>{total.known !== total.count ? `${total.known} with known balances; partial total` : hasSource ? `Amount due: ${formatCents(total.dueCents)}` : "Import required"}</span>
  </Link>;
}

export default async function PortfolioPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("APPROVE_MONEY");
  const query = await searchParams;
  const value = (key: string) => typeof query[key] === "string" ? query[key] : "";
  const filter = PORTFOLIO_FILTERS.includes(value("filter") as PortfolioFilter) ? value("filter") as PortfolioFilter : "latest";
  const report = await getCollectionsPortfolio(user, filter, Number(value("page")), value("q"));
  const href = (f: PortfolioFilter, p = 1) => `/collections/portfolio?${new URLSearchParams({ filter: f, page: String(p), ...(report.search ? { q: report.search } : {}) })}`;
  return <CollectionsFrame section="servicing" title="Portfolio workbench" description="Review the imported portfolio and independent shadow contracts side by side, without combining balances." actions={<><Link href="/collections/servicing" className={styles.button}>Back to servicing</Link><Link href="/collections/openings" className={styles.button}>Open signed contract</Link></>}>
    <p className={styles.muted}>DealerCenter remains the financial source of truth. Standalone balances are calculated from documented signed terms and payment evidence. Prior balances are historical and are not confirmed current receivables.</p>
    {!report.reportDate ? <p className={styles.warning}>No committed DealerCenter Active Accounts report. Current imported balances are not available.</p> : report.reportDate !== report.asOf && <p className={styles.warning}>The latest report is dated {formatDay(report.reportDate)}. Imported balances and amounts due reflect that report, not today.</p>}
    <section className={styles.kpis} aria-label="Separate portfolio totals">
      <Summary title={labels.latest} total={report.totals.latest} date={report.reportDate ? formatDay(report.reportDate) : "No report"} hasSource={Boolean(report.reportDate)} active={filter === "latest"} href={href("latest")}/>
      <Summary title={labels.standalone + " · shadow"} total={report.totals.standalone} date={formatDay(report.asOf)} active={filter === "standalone"} href={href("standalone")}/>
      <Summary title={labels.prior + " · stale"} total={report.totals.prior} date="Various report dates" active={filter === "prior"} href={href("prior")}/>
    </section>
    <nav className={styles.tabbar} aria-label="Portfolio worksheets">{PORTFOLIO_FILTERS.map(f => <Link key={f} href={href(f)} aria-current={filter === f ? "page" : undefined}>{labels[f]} ({f === "exceptions" ? report.exceptions : report.totals[f].count})</Link>)}</nav>
    <form className={styles.actions} action="/collections/portfolio"><input type="hidden" name="filter" value={filter}/><label htmlFor="portfolio-search">Search</label><input id="portfolio-search" name="q" defaultValue={report.search} maxLength={120} placeholder="Customer, reference, stock or VIN"/><button type="submit">Search</button>{report.search && <Link href={`/collections/portfolio?filter=${filter}`}>Clear</Link>}</form>
    {filter === "exceptions" && <p className={styles.muted}>Possible shared vehicle identity does not establish a financial match. Review the supporting records and attach only through the verified contract-opening workflow.</p>}
    <section className={styles.card2}><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Customer / reference</th><th scope="col">Vehicle</th><th scope="col">Source / date</th><th scope="col">Balance</th><th scope="col">Amount due</th><th scope="col">Review</th></tr></thead><tbody>
      {report.rows.map(row => <tr key={`${row.source}:${row.id}`}><td>{row.customer}<br/><small>{row.reference} · {row.accountType === "BHPH" ? "BHPH" : "Lease-to-own"}</small></td><td>{row.vehicle ?? "Not recorded"}<br/><small>{row.stockNumber ?? row.vin ?? ""}</small></td><td>{labels[row.source]}<br/><small>{row.date ? formatDay(row.date) : "Unknown"}</small></td><td>{row.balanceCents === null ? "Unavailable" : formatCents(row.balanceCents)}</td><td>{row.dueCents === null ? "Unavailable" : formatCents(row.dueCents)}</td><td><Link href={row.source === "standalone" ? `/collections/openings?opening=${encodeURIComponent(row.id)}` : `/collections/accounts/${encodeURIComponent(row.id)}?view=ledger`}>{row.source === "standalone" ? "Review contract" : "Open account ledger"}</Link>
        {row.issue && <div className={styles.muted}>{row.issue}</div>}
        {row.overlaps.length > 0 && <details><summary><span className={`${styles.badge} ${styles.badgeWarn}`}>Possible overlap ({row.overlaps.length})</span></summary>{row.overlaps.map(id => <div key={id}><Link href={row.source === "standalone" ? `/collections/accounts/${encodeURIComponent(id)}?view=ledger` : `/collections/openings?opening=${encodeURIComponent(id)}`}>Review related {row.source === "standalone" ? "imported account" : "opening"}</Link></div>)}</details>}
      </td></tr>)}
    </tbody></table></div>{!report.rows.length && <p className={styles.empty}>{filter === "latest" && !report.reportDate ? "Import and confirm a DealerCenter report to see the imported portfolio." : "No records match this worksheet."}</p>}</section>
    <div className={styles.actions}><span>{report.filtered} records · Page {report.page} of {report.pages}</span>{report.page > 1 && <Link href={href(filter, report.page - 1)}>Previous</Link>}{report.page < report.pages && <Link href={href(filter, report.page + 1)}>Next</Link>}</div>
  </CollectionsFrame>;
}

