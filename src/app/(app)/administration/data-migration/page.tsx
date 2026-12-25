import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { isGeneralManager } from "@/server/policies/access";
import { hasCollectionsPermission } from "@/features/collections/config/permissions";
import { listMigrationReceipts, resolveMigrationReceiptScope } from "@/server/migration/import-receipts";
import { DESTINATION_LABEL, type ImportDestination } from "@/server/migration/receipt-domain";
import { migrationProfiles, RECEIPT_FILTERS, receiptOutcome, summarizeReceipts, type ReceiptFilter } from "@/server/migration/profile-catalog";
import styles from "@/features/collections/ui/collections.module.css";

const path = "/administration/data-migration";
const number = (n: number | null) => n === null ? "—" : n.toLocaleString("en-US");
const date = (s: string | null) => s ? s.slice(0, 10) : "—";
const timestamp = (s: string | null) => s ? new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }).format(new Date(s)) : "—";
function receiptHref(destination: ImportDestination, id: string) {
  const encoded = encodeURIComponent(id);
  if (destination === "CRM") return `/crm-next/customers/import?receipt=${encoded}#receipt-${encoded}`;
  if (destination === "SUPPLEMENTARY") return `/collections/import?supplementary=${encoded}#supplementary-import`;
  return `/collections/import?receipt=${encoded}#financial-receipt`;
}
const filters: Record<ReceiptFilter, string> = { ALL: "All attempts", COMMITTED: "Committed", RECOVERED: "Verified recovery", FAILED: "Unresolved failure", OTHER: "Other states" };

export default async function DataMigrationPage({ searchParams }: { searchParams?: Promise<{ status?: string }> }) {
  const actor = await requireCurrentUser();
  const scope = await resolveMigrationReceiptScope(actor);
  if (!scope.collections && !scope.crm) notFound();
  const receipts = await listMigrationReceipts(actor);
  const approveMoney = scope.collections && hasCollectionsPermission(actor, "APPROVE_MONEY");
  const profiles = migrationProfiles(scope, approveMoney);
  const totals = summarizeReceipts(receipts);
  const query = await searchParams;
  const filter = RECEIPT_FILTERS.includes(query?.status as ReceiptFilter) ? query!.status as ReceiptFilter : "ALL";
  const visible = receipts.filter(r => filter === "ALL" || receiptOutcome(r) === filter);
  return <main className={`${styles.page} ${styles.commandFrame}`}>
    <header className={styles.pageHeader}>
      <div><h1>Data migration & reconciliation</h1><p className={styles.pageDescription}>Import evidence, identity exceptions and financial readiness in one workspace.</p></div>
      <Link className={styles.button} href={path}>Refresh receipts</Link>
    </header>
    <section className={styles.panel} aria-label="Start an import">
      <h2>Start an import</h2>
      <p>Choose the destination for your source data. Each import previews records, checks duplicates and retains its own receipt before any records are created or updated.</p>
      <div className={styles.actions}>
        {scope.crm ? <Link className={`${styles.button} ${styles.primary}`} href="/crm-next/customers/import">Import CRM customers (CSV / Excel)</Link> : <span>CRM customer import requires active CRM management and customer-creation access.</span>}
        {scope.collections && <Link className={styles.button} href="/collections/import">Import Collections account reports</Link>}
        {approveMoney && <Link className={styles.button} href="/collections/migration-readiness">Import contract / payment history</Link>}
        {scope.collections && <Link className={styles.button} href="/collections/import#supplementary-import">Review supplementary account matches</Link>}
      </div>
    </section>
    <div className={styles.modeBanner}>Import confirmation is not financial cutover. Existing authorization and evidence checks remain in force.</div>
    <section className={styles.kpis} aria-label="Recent import attempts">
      {[[totals.total, "Recent attempts", "ALL"], [totals.committed, "Committed", "COMMITTED"], [totals.recovered, "Recovered earlier failures", "RECOVERED"], [totals.failed, "Unresolved failures", "FAILED"], [totals.other, "Other states", "OTHER"]].map(([n, label, key]) =>
        <Link key={key} href={`${path}?status=${key}`} className={`${styles.kpi} ${key === "FAILED" ? styles.kpiDanger : key === "COMMITTED" || key === "RECOVERED" ? styles.kpiGood : styles.kpiAccent}`}><strong>{n}</strong><span>{label}</span></Link>)}
    </section>
    <section className={styles.panel}>
      <h2>Migration operations</h2>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th>Workspace</th><th>Purpose</th><th>Action</th></tr></thead>
        <tbody>
          {isGeneralManager(actor) && <tr><td><strong>NHTSA Data Synchronization</strong></td><td>Download and update official automotive research catalogs.</td><td><Link className={styles.button} href={`${path}/nhtsa`}>Open NHTSA</Link></td></tr>}
          <tr><td><strong>Data Synchronization Center</strong></td><td>Track source report changes, financial evidence, conflicts and controlled recovery across authorized domains.</td><td><Link className={`${styles.button} ${styles.primary}`} href={`${path}/synchronization`}>Open synchronization</Link></td></tr>
          <tr><td><strong>Exception Resolution Center</strong></td><td>Review conflicting identities, historical records and import failures; preserve original receipt evidence.</td><td><Link className={`${styles.button} ${styles.primary}`} href={`${path}/exceptions`}>Review exceptions</Link></td></tr>
          {scope.collections && <tr><td><strong>Identity reconciliation</strong></td><td>Review corroborated CRM matches before linking existing accounts.</td><td><Link className={styles.button} href="/collections/reconciliation/customers">Review matches</Link></td></tr>}
          {approveMoney && <tr><td><strong>Mapping versions</strong></td><td>Manage source-history column definitions without modifying servicing balances.</td><td><Link className={styles.button} href={`${path}/mappings`}>Manage mappings</Link></td></tr>}
          <tr><td><strong>Background staging</strong></td><td>Queue validation, monitor progress and retry eligible failures. Final import confirmation remains separate.</td><td><Link className={styles.button} href={`${path}/jobs`}>Open import jobs</Link></td></tr>
        </tbody>
      </table></div>
    </section>
    <section className={styles.panel}>
      <h2>Migration tools</h2>
      <div className={styles.actions}>
        {scope.collections && <><Link className={`${styles.button} ${styles.primary}`} href="/collections/import">Import account reports</Link><Link className={styles.button} href="/collections/reconciliation">Reconcile balances</Link></>}
        {scope.crm && <Link className={`${styles.button} ${!scope.collections ? styles.primary : ""}`} href="/crm-next/customers/import">Import customer directory</Link>}
        {approveMoney && <><Link className={styles.button} href="/collections/migration-readiness">Review source history</Link><Link className={styles.button} href="/collections/cutover-readiness">Cutover readiness</Link></>}
      </div>
    </section>
    <section className={styles.panel}>
      <h2>Import receipts</h2>
      <p className={styles.muted}>Up to 100 recent receipts per source. Earlier failures are not deleted; recovery requires a committed receipt for the exact file. Counts are not portfolio totals.</p>
      <nav className={styles.subnav} aria-label="Filter import receipts">{RECEIPT_FILTERS.map(f => <Link key={f} href={`${path}?status=${f}`} aria-current={filter === f ? "page" : undefined}>{filters[f]}</Link>)}</nav>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th>File / attempt date</th><th>Destination</th><th>Outcome</th><th>Report date</th><th>Rows / records</th><th>Processed</th><th>Review / errors</th><th>Reported balance</th></tr></thead>
        <tbody>{visible.map(r => <tr key={`${r.destination}:${r.id}`}>
          <td><Link href={receiptHref(r.destination, r.id)}><strong>{r.fileName}</strong></Link><br/><small>{timestamp(r.createdAt)}</small></td>
          <td>{DESTINATION_LABEL[r.destination]}</td>
          <td>{r.recovery ? <><strong>{r.recovery.relationship === "ALREADY_IMPORTED" ? "Already imported" : "Recovered"}</strong><br/><small>Original attempt failed; exact file committed in {DESTINATION_LABEL[r.recovery.destination]} on {timestamp(r.recovery.committedAt)}.</small><br/><Link href={receiptHref(r.recovery.destination, r.recovery.receiptId)}>View saved receipt</Link></> : r.status === "COMMITTED" ? <><strong>Committed</strong><br/><small>{timestamp(r.committedAt)}</small></> : r.status === "FAILED" ? <><strong>Failed · unresolved</strong><br/><Link href={receiptHref(r.destination, r.id)}>View issues</Link></> : r.status}</td>
          <td>{date(r.reportDate)}</td><td>{number(r.counts.total)}</td>
          <td>{r.destination === "SUPPLEMENTARY" ? <>Matched {number(r.counts.matched)}<br/>Historical {number(r.counts.historical)}</> : <>Created {number(r.counts.created)}<br/>{r.destination === "CRM" ? <>Existing {number(r.counts.existing)}</> : <>Updated {number(r.counts.updated)} · unchanged {number(r.counts.unchanged)}</>}</>}</td>
          <td>{number(r.counts.review)} / {number(r.counts.errors)}</td>
          <td>{r.totalBalanceCents === null ? "—" : (r.totalBalanceCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}</td>
        </tr>)}</tbody>
      </table></div>
      {!visible.length && <p className={styles.muted}>No receipts in this view.</p>}
    </section>
    <section className={styles.panel}>
      <h2>Supported report profiles</h2>
      <div className={styles.tableWrap}><table className={styles.table}>
        <thead><tr><th>Report / format</th><th>Destination and authority</th><th>Validation / mapping</th><th>Action</th></tr></thead>
        <tbody>{profiles.map(p => <tr key={p.key}><td><strong>{p.label}</strong><br/><small>{p.format}</small></td><td><strong>{p.destination}</strong><br/>{p.authority}</td><td>{p.fields ? <details><summary>{p.fields.filter(f => f.required).length} required fields · View mapping</summary><ul>{p.fields.map(f => <li key={f.field}>{f.columns.join(" / ")} → {f.field}{f.required ? " (required)" : ""}</li>)}</ul></details> : p.key === "crm" ? "Printed directory or customer-only table; report date, name and contact validation" : "Account ID, note date and reference"}</td><td><Link className={styles.button} href={p.href}>Open</Link></td></tr>)}</tbody>
      </table></div>
    </section>
  </main>;
}
