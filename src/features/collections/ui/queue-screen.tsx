import { formatDay } from "../domain/account-ref";
import Link from "next/link";

import { formatCents } from "../domain/money-dates";
import { ANALYTICAL_AGING, QUEUE_DATE_FIELDS, QUEUE_TABS, QUEUE_WHEN, queueDateRange, routineWorkReviewReason, watchingPayment, type AnalyticalAging, type QueueFacts, type QueueTab, type QueueWhen } from "../domain/queue";
import { queueAccountHref, queueHref } from "../domain/queue-navigation";
import { chicagoToday } from "../domain/money-dates";
import { BUCKET_LABELS, BUCKETS, STATUS_LABELS, type AccountStatus } from "../domain/status";
import styles from "./collections.module.css";
import { QueueRowActions } from "./queue-row-actions";

type Row = QueueFacts & { reason: { text: string; tone: "danger" | "warning" | "neutral" } };
type Summary = { brokenPromises: number; promisesDueToday: number; pastDueAccounts: number; pastDueCents: number; contactedToday: number };

const FLAG_LABELS: Record<string, string> = {
  BANKRUPTCY: "Bankruptcy", ATTORNEY_REPRESENTED: "Attorney", CONTACT_RESTRICTED: "Restricted", DISPUTE: "Dispute", DECEASED: "Deceased", SKIP: "Skip", DO_NOT_REPO_REVIEW_HOLD: "Repo hold"
};
const SHORT_TAB: Partial<Record<QueueTab, string>> = { WORK: "Routine work", PAST_DUE: "Past due", BROKEN: "Broken", PROMISES_TODAY: "Promises due", DISABLE: "Disable review", REPO: "Repo", INSURANCE: "Insurance", NEEDS_REVIEW: "Needs review", FLAGGED: "Flagged", MISSING: "Not in import", ALL: "All accounts" };

/** One-click date searches staff use most. */
const QUICK_DATES = [
  { label: "Due today", dateField: "due", when: "today" },
  { label: "Due this week", dateField: "due", when: "this_week" },
  { label: "Due this month", dateField: "due", when: "this_month" },
  { label: "Promises this week", dateField: "promise", when: "this_week" },
  { label: "Contacted today", dateField: "contact", when: "today" },
  { label: "Never contacted", dateField: "contact", when: "never" },
  { label: "Follow-ups today", dateField: "followup", when: "today" },
  { label: "Overdue follow-ups", dateField: "followup", when: "before_today" }
] as const;

function rangeText(when: string, from: string, to: string) {
  const range = queueDateRange(when as QueueWhen, chicagoToday(), from, to);
  if (!range) return "";
  if (range === "NEVER") return "no date yet";
  if (range.from && range.from === range.to) return formatDay(range.from);
  return [range.from ? formatDay(range.from) : "any time", range.to ? formatDay(range.to) : "any time"].join(" to ");
}

function daysChip(days: number) {
  const cls = days >= 30 ? styles.chipDanger : days > 0 ? styles.chipWarn : styles.chipGood;
  return <span className={`${styles.chip} ${cls}`}>{days > 0 ? `${days} day${days === 1 ? "" : "s"} late` : "Current"}</span>;
}

export function QueueScreen({ tab, counts, rows, totalRows, filters, lastImport, importedToday, summary, canImport, collectors = [], currentUserId, page = 1, pages = 1, pageSize = 500 }: {
  tab: QueueTab;
  counts: Record<QueueTab, number>;
  rows: Row[];
  totalRows: number;
  filters: { bucket: string; aging?: AnalyticalAging | ""; type: string; q: string; status: string; collector?: string; sort?: string; dateField?: string; when?: string; from?: string; to?: string };
  lastImport: { committedAt: string | null; asOfDate: string | null } | null;
  importedToday: boolean;
  canImport: boolean;
  summary: Summary;
  collectors?: { id: string; name: string }[];
  currentUserId?: string;
  page?: number;
  pages?: number;
  pageSize?: number;
}) {
  const query = (next: Record<string, string>) => {
    const params = new URLSearchParams({ tab, ...filters, ...next });
    for (const [key, value] of [...params.entries()]) if (!value) params.delete(key);
    return `/collections/queue?${params.toString()}`;
  };
  const filtered = Boolean(filters.bucket || filters.aging || filters.type || filters.status || filters.collector);
  const dateOn = Boolean(filters.dateField && filters.when);
  const dateLabel = dateOn ? `${QUEUE_DATE_FIELDS.find(f => f.key === filters.dateField)?.label ?? "Date"}: ${filters.when === "custom" ? "" : `${QUEUE_WHEN.find(w => w.key === filters.when)?.label ?? ""} · `}${rangeText(filters.when ?? "", filters.from ?? "", filters.to ?? "")}` : "";
  const quickHref = (dateField: string, when: string) => {
    const params = new URLSearchParams({ ...filters, tab: "ALL", dateField, when, from: "", to: "" });
    return `/collections/queue?${params.toString()}`;
  };
  return (
    <>
      {!importedToday ? (
        <p className={styles.warning} role="status">
          {lastImport ? `The latest DealerCenter data is from ${formatDay(lastImport.asOfDate)}.` : "No DealerCenter file has been imported yet."}{" "}
          {canImport ? <><Link href="/collections/import">Import today&apos;s file</Link> so the queue is up to date.</> : "Ask your Collections manager to import the latest file."}
        </p>
      ) : null}

      <div className={styles.kpis}>
        <Link className={`${styles.kpi} ${styles.kpiDanger}`} href={queueHref({ tab: "BROKEN" })}><strong>{summary.brokenPromises}</strong><span>Broken promises</span></Link>
        <Link className={`${styles.kpi} ${styles.kpiWarn}`} href={queueHref({ tab: "PROMISES_TODAY" })}><strong>{summary.promisesDueToday}</strong><span>Promises due today</span></Link>
        <Link className={`${styles.kpi} ${styles.kpiAccent}`} href={queueHref({ tab: "PAST_DUE" })}><strong>{!lastImport && !summary.pastDueAccounts ? "—" : `${summary.pastDueAccounts} · ${formatCents(summary.pastDueCents)}`}</strong><span>Past due</span></Link>
        <div className={`${styles.kpi} ${styles.kpiGood}`}><strong>{summary.contactedToday} / {summary.pastDueAccounts}</strong><span>Contacted today</span></div>
      </div>

      <nav aria-label="Queue views">
        <ul className={styles.tabbar}>
          {QUEUE_TABS.map(item => (
            <li key={item.key}><Link href={query({ tab: item.key })} aria-current={item.key === tab ? "page" : undefined} title={item.label}>{SHORT_TAB[item.key] ?? item.label} <span className={styles.count}>{counts[item.key]}</span></Link></li>
          ))}
        </ul>
      </nav>

      {tab === "WORK" && <p className={styles.muted}>Routine work excludes restricted accounts and accounts needing status review. Use Flagged, Repo or Not in import for exceptions. Confirm contact eligibility before contacting a customer.</p>}

      <form className={styles.toolbar} action="/collections/queue" method="get" role="search" aria-label="Search and filter the queue">
        <input type="hidden" name="tab" value={tab} />
        <label className={styles.srOnly} htmlFor="queue-search">Search name, deal, stock or phone</label>
        <input id="queue-search" type="search" name="q" defaultValue={filters.q} placeholder="Search name, deal, stock or phone" />
        <label className={styles.srOnly} htmlFor="queue-sort">Order</label>
        <select id="queue-sort" name="sort" defaultValue={filters.sort ?? ""} style={{ width: "auto" }}>
          <option value="">Standard order</option>
          <option value="RISK">Highest risk first</option>
        </select>
        <fieldset className={styles.dateSearch}>
          <legend className={styles.srOnly}>Search by date</legend>
          <label>Date<select name="dateField" defaultValue={filters.dateField ?? ""}><option value="">Any date</option>{QUEUE_DATE_FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}</select></label>
          <label>When<select name="when" defaultValue={filters.when ?? ""}><option value="">Any time</option>{QUEUE_WHEN.map(w => <option key={w.key} value={w.key}>{w.label}</option>)}</select></label>
          <label>From<input type="date" name="from" defaultValue={filters.from ?? ""} /></label>
          <label>To<input type="date" name="to" defaultValue={filters.to ?? ""} /></label>
        </fieldset>
        <details className={styles.menu} open={filtered}>
          <summary>Filters{filtered ? " (on)" : ""}</summary>
          <div className={styles.menuList} style={{ display: "grid", gap: 8, padding: 12 }}>
            <label>Portfolio aging<select name="aging" defaultValue={filters.aging ?? ""}><option value="">All aging bands</option>{ANALYTICAL_AGING.map(b => <option key={b.key} value={b.key}>{b.label}</option>)}</select></label>
            <label>Operational bucket<select name="bucket" defaultValue={filters.bucket}><option value="">All buckets</option>{BUCKETS.map(b => <option key={b} value={b}>{BUCKET_LABELS[b]}</option>)}</select></label>
            <label>Type<select name="type" defaultValue={filters.type}><option value="">Lease-to-own and BHPH</option><option value="LEASE_TO_OWN">Lease-to-own</option><option value="BHPH">BHPH</option></select></label>
            {collectors.length > 0 && <label>Assigned to<select name="collector" defaultValue={filters.collector ?? ""}><option value="">All visible accounts</option>{collectors.map(c => <option key={c.id} value={c.id}>{c.id === currentUserId ? `${c.name} (me)` : c.name}</option>)}</select></label>}
            <label>Status<select name="status" defaultValue={filters.status}><option value="">Any status</option>{(Object.keys(STATUS_LABELS) as AccountStatus[]).map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}</select></label>
          </div>
        </details>
        <button type="submit" className={styles.primary}>Search</button>
        {filters.q || filtered || filters.sort || dateOn ? <Link className={styles.button} href={`/collections/queue?tab=${tab}`}>Clear</Link> : null}
      </form>

      <nav aria-label="Quick date searches" className={styles.quickDates}>
        {QUICK_DATES.map(item => {
          const on = filters.dateField === item.dateField && filters.when === item.when;
          return <Link key={item.label} className={`${styles.chip} ${on ? styles.chipOn : ""}`} aria-current={on ? "true" : undefined} href={quickHref(item.dateField, item.when)}>{item.label}</Link>;
        })}
      </nav>

      <p className={styles.muted} aria-live="polite">{totalRows} account{totalRows === 1 ? "" : "s"} to work{dateOn ? ` · ${dateLabel}` : ""}.</p>

      {rows.length === 0 ? <p className={styles.empty}>{!lastImport ? "No imported accounts match this view. Check the import status above." : "No accounts match this view."}</p> : (
        <ul className={styles.callList} aria-label="Accounts to work, most urgent first" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {rows.map(row => {
            // A held or otherwise review-only row is still visible in analytical
            // queues, but should not have one-click outbound contact controls.
            const reviewRequired = routineWorkReviewReason(row) !== null || watchingPayment(row, chicagoToday());
            const urgent = row.reason.tone === "danger";
            const href = queueAccountHref(row.id, { tab, ...filters, page });
            const flags = row.activeFlags.filter(f => FLAG_LABELS[f]);
            return (
              <li key={row.id} className={`${styles.callRow} ${urgent ? styles.callRowUrgent : ""}`}>
                <div>
                  <Link className={styles.callName} href={href}>{row.buyerName}</Link>
                  {flags.map(f => <span key={f} className={`${styles.badge} ${f === "BANKRUPTCY" ? styles.badgePurple : styles.badgeWarn}`} style={{ marginLeft: 6 }}>{FLAG_LABELS[f]}</span>)}
                  <div className={styles.callSub}>{row.vehicleDescription ?? "Vehicle not listed"}{row.dealNumber ? ` · Deal #${row.dealNumber}` : ""}{row.riskScore != null ? ` · risk ${row.riskScore}` : ""}</div>
                  <div className={styles.callSub}>{row.assignedCollectorUserId ? (collectors.find(c => c.id === row.assignedCollectorUserId)?.name ?? "Assigned") : "Unassigned"} · Last contact: {row.lastContactAt ? formatDay(chicagoToday(new Date(row.lastContactAt))) : "None"} · Follow-up: {row.nextActionAt ? formatDay(chicagoToday(new Date(row.nextActionAt))) : "Not scheduled"}</div>
                </div>
                <div>{daysChip(row.daysPastDue)}</div>
                <div style={{ fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{formatCents(row.amountDueCents)}</div>
                <div className={row.reason.tone === "danger" ? styles.reasonDanger : row.reason.tone === "warning" ? styles.reasonWarn : styles.reasonNeutral}>{row.reason.text}</div>
                <QueueRowActions href={href} phone={row.phone} frozen={reviewRequired} claimId={tab === "WORK" && currentUserId && !row.assignedCollectorUserId && !routineWorkReviewReason(row) ? row.id : undefined} />
              </li>
            );
          })}
        </ul>
      )}
      {pages > 1 && <nav className={styles.actions} aria-label="Queue pagination">{page > 1 && <Link className={styles.button} href={query({ page: String(page - 1) })}>Previous</Link>}<span>Page {page} of {pages} · {Math.min((page - 1) * pageSize + 1, totalRows)}–{Math.min(page * pageSize, totalRows)} of {totalRows}</span>{page < pages && <Link className={styles.button} href={query({ page: String(page + 1) })}>Next</Link>}</nav>}
    </>
  );
}
