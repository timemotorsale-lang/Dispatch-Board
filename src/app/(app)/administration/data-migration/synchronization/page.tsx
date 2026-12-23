import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { isGeneralManager } from "@/server/policies/access";
import { CollectionsError } from "@/features/collections/config/permissions";
import { MigrationJobError } from "@/server/migration/import-job-domain";
import { getSynchronizationOverview } from "@/server/migration/synchronization-overview";
import { getSynchronizationFinancial } from "@/server/migration/synchronization-financial";
import { synchronizationPolicy, synchronizationConflicts, synchronizationReceiptHref } from "@/server/migration/synchronization-policy";
import { DESTINATION_LABEL, type ImportDestination, type MigrationReceipt } from "@/server/migration/receipt-domain";
import type { SynchronizationSource } from "@/server/migration/synchronization-domain";
import styles from "@/features/collections/ui/collections.module.css";
import responsive from "./synchronization.module.css";

const hub = "/administration/data-migration";
const path = `${hub}/synchronization`;
const count = (n: number | null | undefined) => n == null ? "Not available" : n.toLocaleString("en-US");
const timestamp = (s: string | null) => s ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }).format(new Date(s)) : "Not available";
const sourceName: Record<ImportDestination, string> = { FINANCIAL: "Active accounts", SUPPLEMENTARY: "Customer / vehicle details", CRM: "CRM customer directory" };
const sourceAction: Record<ImportDestination, string> = { FINANCIAL: "/collections/import", SUPPLEMENTARY: "/collections/import#supplementary-import", CRM: "/crm-next/customers/import" };
const sourceState: Record<SynchronizationSource["state"], string> = { ATTENTION: "Review required", NO_EVIDENCE: "No recent committed evidence", REPORT_DATE_UNKNOWN: "Report date unverified", RECORDED: "Receipt recorded" };
function receiptHref(r: MigrationReceipt) { return synchronizationReceiptHref(r.destination, r.id); }
function changeSummary(r: MigrationReceipt) {
  if (r.destination === "FINANCIAL") return `New ${count(r.counts.created)} · Updated ${count(r.counts.updated)} · Unchanged ${count(r.counts.unchanged)}`;
  if (r.destination === "CRM") return `New ${count(r.counts.created)} · Existing ${count(r.counts.existing)}`;
  return `Matched ${count(r.counts.matched)} · Historical / other ${count(r.counts.historical)}`;
}

function ScopeChanged() {
  return <main className={styles.page}><h1>Data Synchronization Center</h1><p role="alert" className={styles.error}>Your company assignment changed while evidence was loading. Reload to review the currently authorized company.</p><Link className={styles.button} href={path}>Reload synchronization</Link></main>;
}

export default async function SynchronizationPage() {
  const actor = await requireCurrentUser();
  let overview: Awaited<ReturnType<typeof getSynchronizationOverview>>;
  try { overview = await getSynchronizationOverview(actor); }
  catch (error) { if (error instanceof MigrationJobError || error instanceof CollectionsError) { if ([401, 403, 404].includes(error.status)) notFound(); if (error.status === 409) return <ScopeChanged/>; } throw error; }
  const { scope, approveMoney, sources, backlog, receipts } = overview;
  let financial: Awaited<ReturnType<typeof getSynchronizationFinancial>> | null = null;
  try { if (approveMoney) financial = await getSynchronizationFinancial(actor, overview.organizationId); }
  catch (error) { if (error instanceof CollectionsError) { if ([401, 403, 404].includes(error.status)) notFound(); if (error.status === 409) return <ScopeChanged/>; } throw error; }
  const policy = synchronizationPolicy(scope, approveMoney);
  const conflicts = synchronizationConflicts(receipts);
  const currentConflicts = conflicts.filter(c => c.current);
  return <main className={`${styles.page} ${styles.commandFrame}`}>
    <header className={styles.pageHeader}>
      <div><h1>Data Synchronization Center</h1><p className={styles.pageDescription}>Compare source reports, investigate discrepancies and review parallel-operation evidence.</p></div>
      <div className={styles.actions}><Link className={styles.button} href={hub}>Migration center</Link>{isGeneralManager(actor) && <Link className={styles.button} href={hub + "/nhtsa"}>NHTSA catalogs</Link>}<Link className={styles.button} href={path}>Refresh evidence</Link></div>
    </header>
    <div className={styles.modeBanner}>Cutover locked · No automatic financial posting, customer merging, or operational authority changes. Last checked {timestamp(overview.checkedAt)}.</div>
    <section className={styles.kpis} aria-label="Synchronization work requiring attention">
      <Link className={`${styles.kpi} ${backlog.exceptions.open ? styles.kpiWarn : styles.kpiAccent}`} href={`${hub}/exceptions`}><strong>{count(backlog.exceptions.open)}</strong><span>Persisted open exceptions</span></Link>
      <Link className={`${styles.kpi} ${backlog.jobs.queued + backlog.jobs.running ? styles.kpiWarn : styles.kpiAccent}`} href={`${hub}/jobs`}><strong>{count(backlog.jobs.queued + backlog.jobs.running)}</strong><span>Queued / running validations</span></Link>
      <Link className={`${styles.kpi} ${backlog.jobs.recoverableFailures ? styles.kpiWarn : styles.kpiAccent}`} href={`${hub}/jobs`}><strong>{count(backlog.jobs.recoverableFailures)}</strong><span>Retry-eligible validation failures</span></Link>
      <Link className={`${styles.kpi} ${backlog.jobs.expiredPendingPayloads ? styles.kpiDanger : styles.kpiAccent}`} href={`${hub}/jobs`}><strong>{count(backlog.jobs.expiredPendingPayloads)}</strong><span>Expired staged payloads awaiting sweep</span></Link>
    </section>
    <section className={styles.panel}>
      <h2>Source report status</h2>
      <p className={styles.muted}>Manual report synchronization. Last recorded report is based on report date, not upload date. Up to 100 recent Collections receipts and 100 CRM receipts are inspected; older history may exist.</p>
      <div className={styles.tableWrap}><table role="table" className={`${styles.table} ${responsive.table}`}>
        <thead role="rowgroup"><tr role="row"><th role="columnheader">Source</th><th role="columnheader">Latest recorded report</th><th role="columnheader">Changes in that receipt</th><th role="columnheader">Latest attempt</th><th role="columnheader">Outcome</th><th role="columnheader">Action</th></tr></thead>
        <tbody role="rowgroup">{sources.map(s => <tr role="row" key={s.destination}>
          <td role="cell" data-label="Source"><strong>{sourceName[s.destination]}</strong><br/><small>{DESTINATION_LABEL[s.destination]}</small></td>
          <td role="cell" data-label="Latest recorded report">{s.latestCommitted ? <><strong>{s.latestCommitted.reportDate ?? "Date not verified"}</strong><br/><Link href={receiptHref(s.latestCommitted)}>View receipt</Link><br/><small>{timestamp(s.latestCommitted.committedAt)}</small></> : "No recent committed receipt"}</td>
          <td role="cell" data-label="Changes in that receipt">{s.latestCommitted ? <>{changeSummary(s.latestCommitted)}<br/>{s.destination === "FINANCIAL" && s.latestCommitted.totalBalanceCents !== null && <><small>Reported balance {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(s.latestCommitted.totalBalanceCents / 100)}</small><br/></>}<small>Review {count(s.latestCommitted.counts.review)} · Missing {count(s.latestCommitted.counts.missing)}</small></> : "Not available"}</td>
          <td role="cell" data-label="Latest attempt">{s.latestAttempt ? <><Link href={receiptHref(s.latestAttempt)}>{s.latestAttempt.recovery ? "Verified recovery" : s.latestAttempt.status}</Link><br/><small>{timestamp(s.latestAttempt.createdAt)}</small></> : "No attempts"}</td>
          <td role="cell" data-label="Outcome"><strong>{sourceState[s.state]}</strong><br/><small>{s.recentUnresolvedFailures} unresolved recent failures · {s.recentRecoveredFailures} recovered</small></td>
          <td role="cell" data-label="Action"><Link className={styles.button} href={sourceAction[s.destination]}>Open import</Link></td>
        </tr>)}</tbody>
      </table></div>
    </section>
    <section className={styles.panel}>
      <h2>Conflict review & recovery</h2><p className={styles.muted}>Validated jobs: {count(backlog.jobs.validated)} (not committed) · Failed: {count(backlog.jobs.failed)} · Expired: {count(backlog.jobs.expired)} · Reviewed exceptions: {count(backlog.exceptions.reviewed)}. Worker health and scheduler activation are not certified by these counts.</p>
      <p className={styles.muted}>Recent receipt observations are not a substitute for persisted exception review. Review evidence before making changes.</p>
      <div className={styles.actions}><Link className={`${styles.button} ${styles.primary}`} href={`${hub}/exceptions`}>Open Exception Resolution Center</Link><Link className={styles.button} href={`${hub}/jobs`}>Open validation monitor</Link></div>
      <div className={styles.tableWrap}><table role="table" className={`${styles.table} ${responsive.table}`}><thead role="rowgroup"><tr role="row"><th role="columnheader">Observation</th><th role="columnheader">Source receipt</th><th role="columnheader">Evidence / action</th></tr></thead><tbody role="rowgroup">
        {currentConflicts.map(c => <tr role="row" key={c.key}><td role="cell" data-label="Observation"><strong>{c.severity === "BLOCKING" ? "Blocked" : c.severity === "REVIEW" ? "Review" : "Information"}</strong></td><td role="cell" data-label="Source receipt">{c.fileName}<br/><small>{DESTINATION_LABEL[c.destination]}</small></td><td role="cell" data-label="Evidence / action">{c.message}<br/><Link href={c.href}>{c.linkLabel}</Link></td></tr>)}
      </tbody></table></div>
      {!currentConflicts.length && <p className={styles.muted}>No current receipt observations in the recent history. This does not certify that identities or balances match.</p>}
      <details><summary>Historical observations ({conflicts.length - currentConflicts.length})</summary><ul>{conflicts.filter(c => !c.current).map(c => <li key={c.key}>{c.message} · <Link href={c.href}>{c.fileName}</Link></li>)}</ul></details>
    </section>
    {financial && <section className={styles.panel}>
      <h2>Financial reconciliation & readiness</h2>
      <p className={styles.muted}>Authoritative Collections reconciliation worksheet · report as of {financial.asOfDate ?? "not available"} · {financial.fresh ? "Fresh report" : "Report missing or stale"}. Financial authority: {financial.systemOfRecord === "DISPATCH_BOARD" ? "Console ledger" : "Existing external ledger"}.</p>
      <div className={styles.kpis} aria-label="Financial reconciliation metrics">
        <div className={styles.kpi}><strong>{count(financial.counts.all)}</strong><span>Accounts compared / in scope</span></div>
        <div className={styles.kpi}><strong>{financial.matchRatePercent === null ? "Not available" : `${financial.matchRatePercent}%`}</strong><span>Matched accounts</span></div>
        <div className={`${styles.kpi} ${financial.counts.different ? styles.kpiDanger : styles.kpiAccent}`}><strong>{count(financial.counts.different)}</strong><span>Accounts with differences</span></div>
        <div className={styles.kpi}><strong>{count(financial.counts.noContract)}</strong><span>No contract / report evidence</span></div>
        <div className={styles.kpi}><strong>{count(financial.missingProvenance)}</strong><span>Missing source provenance</span></div>
        <div className={styles.kpi}><strong>{count(financial.daysCovered)} / {count(financial.daysNeeded)}</strong><span>Verified required report days</span></div>
      </div>
      <h3>Readiness evidence</h3>
      <p><strong>{financial.evidenceReady ? "Reconciliation and policy evidence checks met" : "Reconciliation or policy evidence checks outstanding"}</strong> · Cutover remains locked.</p>
      {financial.blockers.length > 0 && <ul>{financial.blockers.map(b => <li key={b.code}><Link href={b.href}>{b.label}</Link></li>)}</ul>}
      <div className={styles.tableWrap}><table role="table" className={`${styles.table} ${responsive.table}`}><thead role="rowgroup"><tr role="row"><th role="columnheader">Policy evidence</th><th role="columnheader">Owner</th><th role="columnheader">Status</th></tr></thead><tbody role="rowgroup">{financial.topics.map(t => <tr role="row" key={t.key}><td role="cell" data-label="Policy evidence">{t.label}</td><td role="cell" data-label="Owner">{t.owner}</td><td role="cell" data-label="Status">{t.status}</td></tr>)}</tbody></table></div>
      <div className={styles.actions}><Link className={`${styles.button} ${styles.primary}`} href="/collections/reconciliation">Investigate differences</Link><Link className={styles.button} href="/collections/migration-readiness">Review source history</Link><Link className={styles.button} href="/collections/cutover-packet">Full cutover packet</Link></div>
    </section>}
    <section className={styles.panel}>
      <h2>Data ownership during parallel operation</h2>
      <div className={styles.tableWrap}><table role="table" className={`${styles.table} ${responsive.table}`}><thead role="rowgroup"><tr role="row"><th role="columnheader">Data class</th><th role="columnheader">Authoritative record</th><th role="columnheader">Allowed</th><th role="columnheader">Blocked</th><th role="columnheader">Workspace</th></tr></thead><tbody role="rowgroup">
        {policy.ownership.map(r => <tr role="row" key={r.key}><td role="cell" data-label="Data class"><strong>{r.label}</strong></td><td role="cell" data-label="Authoritative record">{r.authority}</td><td role="cell" data-label="Allowed">{r.allowed}</td><td role="cell" data-label="Blocked">{r.blocked}</td><td role="cell" data-label="Workspace"><Link href={r.href}>{r.linkLabel}</Link></td></tr>)}
      </tbody></table></div>
      <h3>Controlled recovery</h3>
      <div className={styles.tableWrap}><table role="table" className={`${styles.table} ${responsive.table}`}><thead role="rowgroup"><tr role="row"><th role="columnheader">Situation</th><th role="columnheader">Recovery action</th><th role="columnheader">Workspace</th></tr></thead><tbody role="rowgroup">
        {policy.recovery.map(r => <tr role="row" key={r.key}><td role="cell" data-label="Situation"><strong>{r.label}</strong><br/><small>{r.trigger}</small></td><td role="cell" data-label="Recovery action">{r.action}</td><td role="cell" data-label="Workspace"><Link href={r.href}>{r.linkLabel}</Link></td></tr>)}
      </tbody></table></div>
    </section>
  </main>;
}
