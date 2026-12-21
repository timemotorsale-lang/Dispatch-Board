import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowUpRight, CalendarClock, ChartNoAxesCombined, ClipboardList, LayoutDashboard, Wallet, Users } from "lucide-react";
import { formatCents } from "../domain/money-dates";
import { withCommandReturn } from "../domain/command-navigation";
import type { getCommandCenter } from "../server/command-center-service";
import type { getHome } from "../server/home-service";
import type { getCommandPaymentSummary } from "../server/command-financial-service";
import type { getCommandRisk } from "../server/command-risk-service";
import styles from "./command-center.module.css";
import { CommandExportActions } from "./command-export-actions";

export const COMMAND_SHEETS = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "operations", label: "Daily Operations", icon: ClipboardList },
  { key: "portfolio", label: "Portfolio", icon: Wallet },
  { key: "payments", label: "Payments", icon: CalendarClock },
  { key: "performance", label: "Performance", icon: Users },
  { key: "risk", label: "Risk & Trends", icon: ChartNoAxesCombined },
] as const;
export type CommandSheet = typeof COMMAND_SHEETS[number]["key"];
type Data = Awaited<ReturnType<typeof getCommandCenter>>;
type Home = Awaited<ReturnType<typeof getHome>>;

const count = (value: number | null) => value === null ? "—" : value.toLocaleString("en-US");
const money = (value: number | null) => value === null ? "—" : formatCents(value);
const percent = (value: number | null) => value === null ? "—" : `${value}%`;

export function CommandNavigation({ sheet, canReport, period, from, to }: { sheet: CommandSheet; canReport: boolean; period?: string; from?: string; to?: string }) {
  return <nav aria-label="Command Center worksheets" className={styles.sheets}>
    {COMMAND_SHEETS.filter(s => canReport || !["payments", "performance", "risk"].includes(s.key)).map(s => {
      const Icon = s.icon;
      const params = new URLSearchParams({ sheet: s.key });
      if (period && ["today", "this_week", "last_week", "this_month", "last_month", "custom"].includes(period)) params.set("period", period);
      if (period === "custom" && from && /^\d{4}-\d{2}-\d{2}$/.test(from)) params.set("from", from);
      if (period === "custom" && to && /^\d{4}-\d{2}-\d{2}$/.test(to)) params.set("to", to);
      return <Link key={s.key} href={`/collections?${params}`} aria-current={sheet === s.key ? "page" : undefined}><Icon size={15} aria-hidden="true" />{s.label}</Link>;
    })}
  </nav>;
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.panel}><div className={styles.panelHead}><h2>{title}</h2>{action}</div>{children}</section>;
}

function Metric({ label, value, detail, href, tone }: { label: string; value: string; detail?: string; href?: string; tone?: "good" | "warning" | "bad" }) {
  const body = <><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}{href && <ArrowUpRight size={14} className={styles.arrow} aria-hidden="true" />}</>;
  return href ? <Link className={styles.metric} data-tone={tone} href={href}>{body}</Link> : <div className={styles.metric} data-tone={tone}>{body}</div>;
}

function PortfolioTiles({ data }: { data: Data }) {
  const p = data.portfolio;
  const verified = data.freshness === "CURRENT";
  return <div className={styles.metrics}>
    <Metric label="Visible open accounts" value={count(p.count)} detail={verified ? "Current report" : "Local records"} href="/collections/queue?tab=ALL" />
    <Metric label="Outstanding balance" value={money(p.balanceCents)} detail={data.asOf ? `Report ${data.asOf}` : "No verified report"} href={p.balanceCents !== null ? "/collections?sheet=portfolio" : undefined} />
    <Metric label="Current accounts" value={count(p.currentAccounts)} href={p.currentHref} tone="good" />
    <Metric label="Delinquent open accounts" value={count(p.delinquentAccounts)} detail={`${percent(p.pastDuePercent)} of accounts · ${percent(p.delinquentBalancePercent)} of balance`} href="/collections?sheet=portfolio" tone="warning" />
    <Metric label="Past due · all open accounts" value={money(p.delinquentCents)} detail={`${count(p.delinquentAccounts)} accounts`} href="/collections?sheet=portfolio" tone="bad" />
  </div>;
}

function AgingTable({ data }: { data: Data }) {
  return <Panel title="Portfolio aging" action={<><CommandExportActions sheet="portfolio" table="aging" /><Link href="/collections?sheet=portfolio">Portfolio details</Link></>}>
    <div className={styles.scroll}><table className={styles.table}><thead><tr><th scope="col">Aging bucket</th><th scope="col" className={styles.number}>Accounts</th><th scope="col" className={styles.number}>Account share</th><th scope="col" className={styles.number}>Balance</th><th scope="col" className={styles.number}>Past due</th><th scope="col" className={styles.number}>Avg. days late</th></tr></thead><tbody>
      {data.portfolio.analyticalBuckets.map((b, i) => <tr key={b.key}><th scope="row"><Link href={b.href}><span className={styles.bucketDot} data-age={i} />{b.label}</Link></th><td className={styles.number}><Link href={b.href}>{count(b.count)}</Link></td><td className={styles.number}><span className={styles.share}>{percent(b.percent)}{b.percent !== null && <span className={styles.track} aria-hidden="true"><span data-age={i} style={{ width: `${Math.min(100, b.percent)}%` }} /></span>}</span></td><td className={styles.number}>{money(b.balanceCents)}<small className={styles.secondary}>{percent(b.balancePercent)} of balance</small></td><td className={styles.number}>{money(b.pastDueCents)}</td><td className={styles.number}>{count(b.averageDaysPastDue)}</td></tr>)}
    </tbody></table></div><p className={styles.note}>Fixed reporting bands · visible open records. Select a band to see its accounts. Recovery and held accounts remain in financial aging; routine work is separate.</p>
  </Panel>;
}

function OperationsTable({ data, overview = false }: { data: Data; overview?: boolean }) {
  const primary = new Set(["payments-due", "promises-due", "broken-promises", "work", "followups-today", "followups-overdue", "uncontacted"]);
  return <Panel title="Daily operations" action={<>{!overview && <CommandExportActions sheet="operations" table="priorities" />}<Link href={overview ? "/collections?sheet=operations" : "/collections/queue?tab=WORK"}>{overview ? "All priorities" : "Work queue"}</Link></>}><div className={styles.scroll}><table className={styles.table}><thead><tr><th scope="col">Priority</th><th scope="col" className={styles.number}>Accounts</th><th scope="col" className={styles.number}>Amount</th></tr></thead><tbody>{data.operations.filter(o => !overview || primary.has(o.key)).map(o => <tr key={o.key}><th scope="row"><Link href={o.href}>{o.label}</Link></th><td className={styles.number}><Link href={o.href}>{count(o.count)}</Link></td><td className={styles.number}>{o.detailHref ? <Link href={o.detailHref}>{money(o.amountCents)}</Link> : money(o.amountCents)}</td></tr>)}</tbody></table></div></Panel>;
}

function OperationEvidence({ data, detail, page }: { data: Data; detail?: string; page?: string }) {
  if (detail !== "payments-due" && detail !== "promises-due") return null;
  const op = data.operations.find(o => o.key === detail);
  const rows = data.operationDetails[detail];
  const size = 40, pages = Math.max(1, Math.ceil(rows.length / size));
  const requested = Number(page);
  const current = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, pages) : 1;
  const href = (p: number) => `/collections?sheet=operations&detail=${detail}&page=${p}`;
  return <Panel title={detail === "payments-due" ? "Scheduled installment evidence" : "Open promise evidence"} action={<>{(detail !== "payments-due" || data.freshness === "CURRENT") && <CommandExportActions sheet="operations" table="evidence" filters={{ detail }} label="All matching evidence" />}<Link href="/collections?sheet=operations">Close details</Link></>}>
    <p className={styles.note}>{count(rows.length)} evidence records · {money(op?.amountCents ?? null)} known complete amount. Accounts can have multiple promises.</p>
    <div className={styles.scroll}><table className={styles.table}><thead><tr><th scope="col">Account</th><th scope="col">Date</th><th scope="col">Evidence source</th><th scope="col" className={styles.number}>Amount</th></tr></thead><tbody>{rows.slice((current - 1) * size, current * size).map(row => <tr key={row.id}><th scope="row"><Link href={withCommandReturn(row.href, href(current))}>{row.name}</Link></th><td>{row.date}</td><td>{row.source}</td><td className={styles.number}>{money(row.amountCents)}</td></tr>)}</tbody></table></div>
    <nav aria-label="Evidence pages" className={styles.note}>{current > 1 && <Link href={href(current - 1)}>Previous · </Link>}Page {current} of {pages}{current < pages && <Link href={href(current + 1)}> · Next</Link>}</nav>
  </Panel>;
}

function PaymentEvidence({ totals }: { totals: Awaited<ReturnType<typeof getCommandPaymentSummary>> | null }) {
  const history = totals?.find(row => row.group === "history"), reported = totals?.find(row => row.group === "reported");
  return <Panel title="Today's payment evidence" action={<Link href="/collections?sheet=payments&period=today">Transactions</Link>}><ul className={styles.list}><li><Link href="/collections?sheet=payments&period=today&detail=history">Imported receipts</Link><strong>{history?.count ? money(history.receivedCents) : "—"}</strong></li><li><Link href="/collections?sheet=payments&period=today&detail=history">Imported returns / reversals</Link><strong>{history?.count ? money(history.reversedCents) : "—"}</strong></li><li><Link href="/collections?sheet=payments&period=today&detail=reported">Customer-reported claims</Link><strong>{reported?.count ? money(reported.reportedCents) : "—"}</strong></li></ul><p className={styles.note}>{totals ? "Recorded evidence only; not a verified total of funds settled today. Registers may overlap." : "Payment evidence unavailable. Open Payments to review."}</p></Panel>;
}

function PortfolioTrend({ data }: { data: Awaited<ReturnType<typeof getCommandRisk>> | null }) {
  return <Panel title="Six-month delinquency" action={<Link href="/collections?sheet=risk">Risk & trends</Link>}>
    {data ? <div className={styles.scroll}><table className={styles.table}><thead><tr><th scope="col">Month</th><th scope="col">Report date</th><th scope="col" className={styles.number}>Past due %</th></tr></thead><tbody>{data.points.map(p => {
      const rate = p.observation?.coverage ? p.observation.pastDuePercent : null;
      return <tr key={p.month}><th scope="row">{p.month}</th><td>{p.run?.asOf ?? "No report"}{p.observation && !p.observation.coverage ? " · Incomplete" : ""}</td><td className={styles.number}><span className={styles.share}>{percent(rate)}{rate !== null && <span className={styles.track} aria-hidden="true"><span style={{ width: `${Math.min(100, rate)}%` }} /></span>}</span></td></tr>;
    })}</tbody></table></div> : <p className={styles.note}>Historical report evidence unavailable. Open Risk & Trends to review.</p>}
  </Panel>;
}

function WorkTable({ data }: { data: Data }) {
  return <Panel title="Work next" action={<Link href="/collections/queue?tab=WORK">Open eligible queue</Link>}>
    {data.work.length ? <div className={styles.scroll}><table className={styles.table}><thead><tr><th scope="col">Account / next action</th><th scope="col" className={styles.number}>Days late</th><th scope="col" className={styles.number}>Amount due</th></tr></thead><tbody>{data.work.map(w => <tr key={w.id}><th scope="row"><Link href={w.href}>{w.name}</Link><small className={styles.secondary}>{w.reason.text}</small></th><td className={styles.number}>{w.daysPastDue}</td><td className={styles.number}>{money(w.amountDueCents)}</td></tr>)}</tbody></table></div> : <p className={styles.note}>No eligible accounts in your current work queue. Review import status and separate exception queues if necessary.</p>}
  </Panel>;
}

function Exceptions({ home }: { home: Home }) {
  return <Panel title={home.isAdmin ? "Management exceptions" : "Your requests"} action={<Link href="/collections/approvals">Review</Link>}><ul className={styles.list}>{home.decisions.map(d => <li key={d.key}><span>{d.label}</span><strong>{count(d.count)}</strong></li>)}<li><Link href="/collections/inbox">Unread communications</Link><strong>{count(home.unreadCount)}</strong></li></ul></Panel>;
}

export function CommandDataStatus({ data, home }: { data: Data; home: Home }) {
  const descriptions = { CURRENT: "Current committed report", STALE: "Stale report — amounts may not reflect today", PARTIAL: "Incomplete report coverage — amounts may be unavailable", MISSING: "No committed Active Accounts report" };
  return <div className={styles.dataStatus} data-state={data.freshness} role="status"><strong>{descriptions[data.freshness]}</strong><span>{data.asOf ? `As of ${data.asOf}` : "Not imported"} · {data.visibleScope === "ASSIGNED" ? "Assigned accounts" : "Authorized accounts"}</span>{data.coverageGapAccounts > 0 && <span>{count(data.coverageGapAccounts)} accounts without matching report evidence</span>}{data.absentFromImportAccounts > 0 && <Link href="/collections/queue?tab=MISSING">{count(data.absentFromImportAccounts)} flagged missing from report</Link>}{home.links.some(l => l.href === "/collections/import") && <Link href="/collections/import">Import center</Link>}</div>;
}

export function CommandOverview({ data, home, sheet, canReport, paymentSummary, riskSummary = null, detail, page }: { data: Data; home: Home; sheet: "overview" | "operations" | "portfolio"; canReport: boolean; paymentSummary: Awaited<ReturnType<typeof getCommandPaymentSummary>> | null; riskSummary?: Awaited<ReturnType<typeof getCommandRisk>> | null; detail?: string; page?: string }) {
  return <>
    <CommandDataStatus data={data} home={home} />
    {sheet !== "operations" && <PortfolioTiles data={data} />}
    {sheet === "overview" && <>
      <div className={styles.links}><CommandExportActions sheet="overview" table="summary" label="Executive summary" /></div>
      <div className={styles.grid}><AgingTable data={data} /><OperationsTable data={data} overview /></div>
      <div className={styles.grid}><WorkTable data={data} /><Exceptions home={home} /></div>
      {canReport && <div className={styles.grid}><PaymentEvidence totals={paymentSummary} /><PortfolioTrend data={riskSummary} /></div>}
      {canReport && <div className={styles.links}><Link href="/collections?sheet=payments">Payment activity <ArrowUpRight size={14} /></Link><Link href="/collections?sheet=performance">Collector activity <ArrowUpRight size={14} /></Link><Link href="/collections?sheet=risk">Portfolio trend and migration <ArrowUpRight size={14} /></Link></div>}
    </>}
    {sheet === "operations" && <><OperationEvidence data={data} detail={detail} page={page} /><div className={styles.grid}><OperationsTable data={data} /><WorkTable data={data} /></div><div className={styles.grid}><Exceptions home={home} /><Panel title="Daily readiness"><ul className={styles.list}>{home.checklist.map(item => <li key={item.key}><span>{item.href ? <Link href={item.href}>{item.text}</Link> : item.text}</span><strong>{item.state === "done" ? "Done" : item.state === "problem" ? "Review" : "Waiting"}</strong></li>)}</ul></Panel></div></>}
    {sheet === "portfolio" && <><AgingTable data={data} /><Panel title="Contract mix" action={<CommandExportActions sheet="portfolio" table="mix" />}><div className={styles.scroll}><table className={styles.table}><thead><tr><th scope="col">Contract type</th><th className={styles.number} scope="col">Accounts</th><th className={styles.number} scope="col">Outstanding balance</th></tr></thead><tbody>{data.portfolio.types.map(t => <tr key={t.key}><th scope="row"><Link href={t.href}>{t.label}</Link></th><td className={styles.number}><Link href={t.href}>{count(t.count)}</Link></td><td className={styles.number}>{money(t.balanceCents)}</td></tr>)}</tbody></table></div></Panel>{home.isAdmin && <div className={styles.links}><Link href="/collections/portfolio">Separate imported and standalone shadow portfolio <ArrowUpRight size={14} /></Link><Link href="/collections/contract-completion">Payoff and completion review <ArrowUpRight size={14} /></Link></div>}</>}
  </>;
}
