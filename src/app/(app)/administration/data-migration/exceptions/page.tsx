import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { CollectionsError, hasCollectionsPermission } from "@/features/collections/config/permissions";
import { exceptionLabels, listMigrationExceptions } from "@/server/migration/exception-center";
import { listMigrationJobs } from "@/server/migration/import-jobs";
import styles from "@/features/collections/ui/collections.module.css";
import { ExceptionReview, ExceptionSync, HistoricalExceptionRestore } from "./exception-controls";

const route = "/administration/data-migration/exceptions";
const sourceLabel: Record<string, string> = { CRM: "CRM directory", FINANCIAL: "Financial snapshot", SUPPLEMENTARY: "Supplementary archive" };
const statusLabel: Record<string, string> = { OPEN: "Open", RESOLVED: "Resolved", REVIEWED: "Reviewed — not resolved" };
function sourceHref(source: string, id: string) {
  const key = encodeURIComponent(id);
  return source === "CRM" ? `/crm-next/customers/import?receipt=${key}#receipt-${key}` : source === "SUPPLEMENTARY" ? `/collections/import?supplementary=${key}#supplementary-import` : `/collections/import?receipt=${key}#financial-receipt`;
}

export default async function ExceptionsPage({ searchParams }: { searchParams: Promise<{ status?: string; source?: string; page?: string; q?: string }> }) {
  const actor = await requireCurrentUser();
  const data = await listMigrationExceptions(actor, await searchParams).catch(error => { if (error instanceof CollectionsError && [401, 403].includes(error.status)) notFound(); throw error; });
  const jobFailures = (await listMigrationJobs(actor)).jobs.filter(j => j.status === "FAILED" || j.status === "EXPIRED");
  const href = (page: number) => route + "?" + new URLSearchParams({ status: data.selectedStatus, source: data.selectedSource, q: data.q, page: String(page) }).toString();
  return <main className={`${styles.page} ${styles.commandFrame}`}>
    <header className={styles.pageHeader}><div><Link href="/administration/data-migration">← Data migration</Link><h1>Exception Resolution Center</h1><p className={styles.pageDescription}>Resolve verified duplicate evidence and review excluded records without changing accounts or balances.</p></div><ExceptionSync /></header>
    <section className={styles.kpis} aria-label="Exception counts">{Object.entries(statusLabel).map(([status,label]) => <Link key={status} className={styles.kpi} href={route + "?status=" + status}><strong>{data.counters[status] ?? 0}</strong><span>{label}</span></Link>)}</section>
    <section className={styles.panel}>
      <div className={styles.actions}>
        {data.sources.includes("FINANCIAL") && <><Link className={styles.button} href="/collections/reconciliation/customers">Account identity review</Link><Link className={styles.button} href="/collections/import">Correct source / review historical records</Link></>}
        {data.sources.includes("FINANCIAL") && hasCollectionsPermission(actor, "APPROVE_MONEY") && <Link className={styles.button} href="/administration/data-migration/mappings">Correct history mappings</Link>}
        {data.sources.includes("CRM") && <Link className={styles.button} href="/crm-next/customers/import">CRM directory import</Link>}
        <Link className={styles.button} href="/administration/data-migration/jobs">Import processing / retry</Link>
      </div>
      <p className={styles.muted}>Scan up to 100 recent receipts per source. New confirmed CRM imports preserve skipped rows automatically; older batches can restore excluded evidence using the exact original workbook and creation audit. A reviewed exclusion stays excluded; a failed attempt is resolved by verified exact-file recovery, not by closing its review.</p>
      <form action={route} method="get" className={styles.form}>
        <label>Status<select name="status" defaultValue={data.selectedStatus}><option value="ALL">All statuses</option>{Object.entries(statusLabel).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
        <label>Source<select name="source" defaultValue={data.selectedSource}><option value="ALL">All authorized sources</option>{data.sources.map(s=><option key={s} value={s}>{sourceLabel[s]}</option>)}</select></label>
        <label>Find exception<input name="q" defaultValue={data.q} maxLength={100} placeholder="Name, file, receipt ID or issue" /></label>
        <div className={styles.actions}><button className={styles.primary}>Filter</button><Link className={styles.button} href={route}>Clear</Link></div>
      </form>
      <p role="status">{data.total.toLocaleString("en-US")} exceptions · Page {data.page} of {data.pageCount}</p>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Record / receipt</th><th>Issue / source</th><th>Status</th><th>Resolution</th></tr></thead>
      <tbody>{data.rows.map(row => <tr key={row.id}>
        <td><strong>{row.label}</strong>{row.sourceRow > 0 && <div>Row {row.sourceRow}</div>}<Link href={sourceHref(row.sourceType,row.sourceId)}>Open source receipt</Link></td>
        <td><strong>{exceptionLabels[row.kind] ?? row.kind}</strong><br/>{sourceLabel[row.sourceType]}<br/><small>{row.message}</small></td>
        <td>{statusLabel[row.status] ?? row.status}{row.resolution && <><br/><small>{row.resolution === "VERIFIED_DUPLICATE" ? "Existing customer verified" : row.resolution === "EXACT_FILE_RECOVERY" ? "Exact file recovered" : row.resolution === "DETAILS_RESTORED" ? "Excluded rows restored" : "Retained excluded"}</small></>}</td>
        <td>{row.kind === "HISTORICAL_CRM_BATCH" && row.status !== "RESOLVED" && <HistoricalExceptionRestore receiptId={row.sourceId}/>}<ExceptionReview key={`${row.id}:${row.version}`} row={row}/></td>
      </tr>)}</tbody></table></div>
      {!data.rows.length && <p className={styles.muted}>No exceptions match these filters. Scan recent receipts to check for historical issues.</p>}
      <div className={styles.actions}>{data.page > 1 && <Link className={styles.button} href={href(data.page - 1)}>Previous</Link>}{data.page < data.pageCount && <Link className={styles.button} href={href(data.page + 1)}>Next</Link>}</div>
    </section>
    <section className={styles.panel}><h2>Background validation failures</h2><p className={styles.muted}>{jobFailures.length} failed or expired jobs among the 100 most recent authorized jobs. These are validation jobs, not financial import receipts.</p>
      {jobFailures.length > 0 && <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>File</th><th>Status</th><th>Next step</th></tr></thead><tbody>{jobFailures.map(job => <tr key={job.id}><td>{job.fileName}</td><td>{job.status}</td><td><Link href="/administration/data-migration/jobs">{job.canRetry ? "Retry from processing queue" : "Review or upload again"}</Link></td></tr>)}</tbody></table></div>}
    </section>
  </main>;
}
