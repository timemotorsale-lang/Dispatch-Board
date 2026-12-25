import Link from "next/link";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getServicingWorkbench, SERVICING_FILTERS, type ServicingFilter } from "@/features/collections/server/servicing-workbench";
import { formatDay } from "@/features/collections/domain/account-ref";
import { formatCents } from "@/features/collections/domain/money-dates";
import { resolveCollectionsMode, resolveSendingMode } from "@/features/collections/config/flags";
import { INTEGRATIONS, integrationMode } from "@/features/collections/server/integrations/registry";
import styles from "@/features/collections/ui/collections.module.css";

export default async function CollectionsServicingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("VIEW");
  const query = await searchParams;
  const filter = SERVICING_FILTERS.includes(query.filter as ServicingFilter) ? query.filter as ServicingFilter : "all";
  const d = await getServicingWorkbench(user, filter, Number(query.page));
  const href = (f: ServicingFilter, p = 1) => `/collections/servicing?filter=${f}&page=${p}`;
  const filters = [["all", "Open accounts", d.total], ["missing-contract", "Needs contract", d.missingContract], ["has-contract", "Contract recorded", d.hasContract], ["missing-import", "Missing from import", d.missingFromImport]] as const;
  const simulationsReady = INTEGRATIONS.filter(item => integrationMode(item.key) === "TEST").length;
  return <CollectionsFrame section="servicing" title="Servicing workbench">
    {d.isAdmin && <nav className={styles.tabbar} aria-label="Servicing worksheets">
      <Link href="/collections/servicing" aria-current="page">Imported accounts</Link>
      <Link href="/collections/activation">Activation</Link>
      <Link href="/collections/portfolio">Portfolio</Link>
      <Link href="/collections/openings">Standalone contracts</Link>
      <Link href="/collections/onboarding">Retail handoff</Link>
      <Link href="/collections/daily-close">Imported daily close</Link>
      <Link href="/collections/standalone-close">Standalone daily close</Link>
      <Link href="/collections/period-control">Posting periods</Link>
      <Link href="/collections/accounting">Accounting</Link>
      <Link href="/collections/standalone-accounting">Standalone accounting</Link>
      <Link href="/collections/settlement">Settlement</Link>
      <Link href="/collections/contract-completion">Contract completion</Link>
    </nav>}
    <div className={styles.actions}>
      <Link className={styles.button} href="/collections/reconciliation">Reconcile balances</Link>
      <Link className={styles.button} href="/collections/disputes">Disputes</Link>
      {d.isAdmin && <><Link className={styles.button} href="/collections/cutover-readiness">Parallel-run readiness</Link><Link className={styles.button} href="/collections/ownership">Work ownership</Link><Link className={styles.button} href="/collections/portal-readiness">Portal setup</Link><Link className={styles.button} href="/collections/integrations?sheet=outbox">Provider outbox</Link></>}
      {d.isAdmin && <><Link className={styles.button} href="/collections/migration-readiness">Migration readiness</Link><Link className={styles.button} href="/collections/cutover-packet">Cutover planning</Link></>}
    </div>
    <p className={styles.muted}>Latest financial report: {d.asOfDate ? formatDay(d.asOfDate) : "Not on file"}. Contract setup does not verify balances.</p>
    <nav className={styles.tabbar} aria-label="Servicing account filters">{filters.map(([key, title, count]) => <Link key={key} className={styles.button} aria-current={filter === key ? "page" : undefined} href={href(key)}>{title} ({count})</Link>)}</nav>
    <section className={styles.card2}><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Customer / deal</th><th>Account type</th><th>Imported balance</th><th>Servicing record</th><th>Next action</th></tr></thead><tbody>
      {d.accounts.map(a => <tr key={a.id}><td><Link href={`/collections/accounts/${a.id}`}>{a.buyerNameRaw}</Link><br/><small>{a.dealNumber ?? "No deal number"}</small></td><td>{a.accountType === "BHPH" ? "BHPH" : "Lease-to-own"}</td><td>{formatCents(a.totalBalanceCents)}{a.missingFromImportAt && <small> (missing from latest report)</small>}</td><td>{a.servicingContract ? `${a.servicingContract.source.replace(/DEALERCENTER/gi, "SOURCE_SYSTEM").replaceAll("_", " ")} / ${a.servicingContract.schedules[0] ? `Schedule v${a.servicingContract.schedules[0].version}` : "No schedule"}` : "No servicing contract"}</td><td><Link className={styles.button} href={`/collections/accounts/${a.id}?view=ledger`}>{a.servicingContract ? "Open ledger" : d.isAdmin ? "Prepare contract" : "View account"}</Link>{a.servicingContract && <> <Link href={`/collections/accounts/${a.id}/financial-documents`}>Documents</Link></>}</td></tr>)}
    </tbody></table></div>{!d.accounts.length && <p className={styles.empty}>No accounts match this filter.</p>}</section>
    <div className={styles.actions}><span>{d.filtered} accounts · Page {d.page} of {d.pages}</span>{d.page > 1 && <Link href={href(filter, d.page - 1)}>Previous</Link>}{d.page < d.pages && <Link href={href(filter, d.page + 1)}>Next</Link>}</div>
    {d.isAdmin && <details className={styles.panel}>
      <summary>Access &amp; integration status</summary>
      <p className={styles.muted}>Access: {resolveCollectionsMode()} · SMS: {resolveSendingMode("SMS")} · Email: {resolveSendingMode("EMAIL")} · {simulationsReady} of {INTEGRATIONS.length} providers in TEST mode. Financial authority unchanged; live provider execution disabled.</p>
      <div className={styles.actions}><Link className={styles.button} href="/collections/integrations">Integration settings</Link><Link className={styles.button} href="/collections/documents">Document templates</Link><Link className={styles.button} href="/collections/portal-readiness">Portal setup</Link></div>
      <p className={styles.muted}>Use isolated data and synthetic records for provider checks. Never send a real customer message, charge a card or mark a recovery action completed as a test.</p>
    </details>}
  </CollectionsFrame>;
}
