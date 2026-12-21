import Link from "next/link";
import { formatDay } from "../domain/account-ref";
import { withCommandReturn } from "../domain/command-navigation";
import { formatCents } from "../domain/money-dates";
import { RISK_BUCKETS, RISK_DESTINATIONS, RISK_LABELS, type RiskBucket, type RiskDestination } from "../domain/command-risk";
import type { getCommandRisk } from "../server/command-risk-service";
import styles from "./collections.module.css";

type Data = Awaited<ReturnType<typeof getCommandRisk>>;
const number = (n: number | null | undefined) => n === null || n === undefined ? "—" : n.toLocaleString("en-US");
const percent = (n: number | null | undefined) => n === null || n === undefined ? "—" : `${n}%`;
const COLORS: Record<RiskBucket, string> = { CURRENT: "#38764d", D1_30: "#a47725", D31_60: "#b45f35", D61_90: "#ab4343", D91_PLUS: "#742d51" };
const PAGE_SIZE = 25;

function cellUrl(from: RiskBucket, to: RiskDestination, page = 1, q = "") {
  return `/collections?${new URLSearchParams({ sheet: "risk", riskFrom: from, riskTo: to, riskPage: String(page), riskQ: q })}#migration-evidence`;
}

export function CommandRiskScreen({ data, filters = {} }: { data: Data; filters?: { from?: string; to?: string; page?: string; q?: string } }) {
  const matrix = data.matrix;
  const from = RISK_BUCKETS.find(b => b === filters.from), to = RISK_DESTINATIONS.find(b => b === filters.to);
  const cell = from && to ? { from, to } : null;
  const search = (filters.q ?? "").slice(0, 150);
  const page = /^\d{1,8}$/.test(filters.page ?? "") ? Math.max(1, Number(filters.page)) : 1;
  const members = cell ? matrix.movements.filter(row => row.from === cell.from && row.to === cell.to) : [];
  const filtered = members.filter(r => (r.reference ?? "").toLowerCase().includes(search.trim().toLowerCase()));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const visiblePage = Math.min(page, pages);
  const observed = data.points.filter(p => p.observation?.coverage).length;
  return (
    <div className={styles.dashGrid}>
      <section className={`${styles.card2} ${styles.span2}`} aria-labelledby="command-risk-trend">
        <div className={styles.cardHead}><h2 id="command-risk-trend">Six-month delinquency trend</h2><span className={styles.muted}>{observed} of 6 months with usable snapshots</span></div>
        <div className={styles.cardBody}>
          <p className={styles.muted}>{data.scope} · Latest committed DealerCenter Active Accounts report per calendar month. No independent shadow balances. Where a report is absent or incomplete, no value is imputed.</p>
          <div className={styles.tableWrap}><table className={styles.table}>
            <thead><tr><th>Month</th><th>Report as of</th><th>Reported accounts</th><th>Age distribution</th>{RISK_BUCKETS.map(b => <th key={b} scope="col" className={styles.num}>{RISK_LABELS[b]}</th>)}<th className={styles.num}>Past due %</th><th className={styles.num}>Past due</th><th className={styles.num}>Balance</th></tr></thead>
            <tbody>{data.points.map(p => {
              const o = p.observation?.coverage ? p.observation : null;
              return <tr key={p.month}><th scope="row">{p.month}</th><td>{p.run ? formatDay(p.run.asOf) : "No report"}{p.observation && !p.observation.coverage ? <><br /><span className={styles.badgeBad}>Incomplete</span></> : null}{p.run?.omittedAccounts ? <><br /><small>{number(p.run.omittedAccounts)} omitted at import</small></> : null}</td><td className={styles.num}>{number(o?.rowCount)}</td>
                <td style={{ minWidth: 96 }}>{o && o.rowCount > 0 ? <div aria-hidden="true" style={{ display: "flex", overflow: "hidden", height: 11, borderRadius: 3, marginTop: 3 }}>{RISK_BUCKETS.filter(b => o.counts[b] > 0).map(b => <span key={b} style={{ flex: o.counts[b], background: COLORS[b] }} />)}</div> : "—"}</td>
                {RISK_BUCKETS.map(b => <td key={b} className={styles.num}>{number(o?.counts[b])}</td>)}<td className={styles.num}>{percent(o?.pastDuePercent)}</td><td className={styles.num}>{o ? formatCents(o.pastDueCents) : "—"}</td><td className={styles.num}>{o ? formatCents(o.balanceCents) : "—"}</td></tr>;
            })}</tbody>
          </table></div>
          <p className={styles.muted}>Aging is based on reported days past due (not operational grace rules). Reported counts include the rows actually present, not a historical reconstruction of staff assignment, repossession or closure status. Omitted accounts are not presumed paid off.</p>
          {!observed && data.canImport && <Link href="/collections/import">Review committed import history</Link>}
        </div>
      </section>

      <section className={`${styles.card2} ${styles.span2}`} aria-labelledby="command-risk-matrix">
        <div className={styles.cardHead}><h2 id="command-risk-matrix">Monthly roll-rate matrix</h2><span className={styles.muted}>{matrix.previousAsOf ? formatDay(matrix.previousAsOf) : "Prior month missing"} → {matrix.currentAsOf ? formatDay(matrix.currentAsOf) : "Current month missing"}</span></div>
        <div className={styles.cardBody}>
          {!matrix.available ? <p className={styles.empty}>Insufficient comparable history. A usable committed report is required in both the current and previous calendar months.</p> : <>
            <div className={styles.kpis} aria-label="Comparison coverage" style={{ marginTop: 8 }}>
              <div className={`${styles.kpi} ${styles.kpiAccent}`}><strong>{number(matrix.total)}</strong><span>Prior report accounts</span></div>
              <div className={`${styles.kpi} ${styles.kpiGood}`}><strong>{number(matrix.improved)}</strong><span>Moved to a better aging band</span></div>
              <div className={`${styles.kpi} ${styles.kpiDanger}`}><strong>{number(matrix.worse)}</strong><span>Moved to a worse aging band</span></div>
              <div className={`${styles.kpi} ${styles.kpiWarn}`}><strong>{number(matrix.unknown)}</strong><span>Absent without confirmed closure</span></div>
              <div className={`${styles.kpi} ${styles.kpiGood}`}><strong>{percent(matrix.curePercent)}</strong><span>{number(matrix.cured)} of {number(matrix.lateBase)} prior late accounts now current</span></div>
            </div>
            <div className={styles.tableWrap}><table className={styles.table}>
              <thead><tr><th scope="col">From / To</th><th className={styles.num} scope="col">Prior count</th>{RISK_DESTINATIONS.map(to => <th key={to} className={styles.num} scope="col">{RISK_LABELS[to]}</th>)}</tr></thead>
              <tbody>{matrix.rows.map(row => <tr key={row.bucket}><th scope="row">{RISK_LABELS[row.bucket]}</th><td className={styles.num}>{number(row.total)}</td>{row.cells.map(c => {
                const fromRank = RISK_BUCKETS.indexOf(row.bucket), toRank = RISK_BUCKETS.indexOf(c.to as RiskBucket);
                const tone = c.to === "UNKNOWN" ? styles.badgeWarn : toRank < 0 ? styles.badge : toRank > fromRank ? styles.badgeBad : toRank < fromRank ? styles.badgeGood : styles.badge;
                return <td key={c.to} className={styles.num}>{c.count > 0 ? <Link href={cellUrl(row.bucket, c.to)} style={{ whiteSpace: "nowrap", padding: "3px 7px" }} className={`${styles.badge} ${tone}`} aria-current={cell?.from === row.bucket && cell?.to === c.to ? "true" : undefined} aria-label={`${RISK_LABELS[row.bucket]} to ${RISK_LABELS[c.to]}: ${c.count} accounts, ${c.percent} percent. Show records.`}>{percent(c.percent)} <small>({number(c.count)})</small></Link> : c.percent === null ? "—" : "0%"}</td>;
              })}</tr>)}</tbody>
            </table></div>
            <p className={styles.muted}>{number(matrix.matched)} matched · {number(matrix.closed)} manager-confirmed closed by report date · {number(matrix.unknown)} unknown · {number(matrix.newlyReported)} newly appearing in the later report (not necessarily new originations). Percentages use all prior rows, including unknown and closed; rounding can affect row totals.</p>
            {cell && <section id="migration-evidence" aria-label="Selected migration evidence" style={{ marginTop: 10 }}>
              <form className={styles.toolbar} action="/collections" method="get">
                <strong>{RISK_LABELS[cell.from]} → {RISK_LABELS[cell.to]} · {number(members.length)} accounts</strong>
                <input type="hidden" name="sheet" value="risk" /><input type="hidden" name="riskFrom" value={cell.from} /><input type="hidden" name="riskTo" value={cell.to} />
                <input name="riskQ" type="search" defaultValue={search} placeholder="Search deal reference" aria-label="Search selected migration records by deal reference" maxLength={150} />
                <button type="submit">Search</button><Link href="/collections?sheet=risk">Close detail</Link>
              </form>
              <div className={styles.tableWrap}><table className={styles.table}>
                <thead><tr><th>Account</th><th>Deal reference</th><th className={styles.num}>Prior days late</th><th className={styles.num}>Later days late</th><th>Evidence</th></tr></thead>
                <tbody>{filtered.slice((visiblePage - 1) * PAGE_SIZE, visiblePage * PAGE_SIZE).map(row => <tr key={row.accountId}><th scope="row"><Link href={withCommandReturn(`/collections/accounts/${encodeURIComponent(row.accountId)}`, cellUrl(cell.from, cell.to, visiblePage, search))}>{row.label}</Link></th><td>{row.reference ?? "—"}</td><td className={styles.num}>{number(row.previousDays)}</td><td className={styles.num}>{number(row.currentDays)}</td><td>{row.confirmedClosedOn ? `Confirmed ${formatDay(row.confirmedClosedOn)}` : row.to === "UNKNOWN" ? "Absent from later report" : "Matched snapshot"}</td></tr>)}</tbody>
              </table></div>
              <div className={styles.actions} style={{ marginTop: 8 }}><span role="status">{number(filtered.length)} matching records · Page {visiblePage} of {pages}</span>{visiblePage > 1 && <Link href={cellUrl(cell.from, cell.to, visiblePage - 1, search)}>Previous</Link>}{visiblePage < pages && <Link href={cellUrl(cell.from, cell.to, visiblePage + 1, search)}>Next</Link>}</div>
            </section>}
          </>}
        </div>
      </section>
      <section className={`${styles.card2} ${styles.span2}`} aria-labelledby="command-risk-coverage">
        <div className={styles.cardHead}><h2 id="command-risk-coverage">Further risk reporting</h2><Link href="/collections/dashboard">Existing management reports</Link></div>
        <div className={styles.cardBody}>
          <p className={styles.muted}>Historical loan-level origination and transaction evidence is required for verified static-pool, vintage, liquidation, first-payment-default and loss analyses. This worksheet does not infer these from Active Accounts snapshots.</p>
        </div>
      </section>
    </div>
  );
}
