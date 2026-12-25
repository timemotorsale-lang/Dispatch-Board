import Link from "next/link";
import styles from "@/features/collections/ui/collections.module.css";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getPostingQueue } from "@/features/collections/server/posting-verification";
import { PostingQueue } from "@/features/collections/ui/posting-verification";
import { getReconciliation, RECONCILIATION_FILTERS, type ReconciliationFilter } from "@/features/collections/server/reconciliation-service";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { ReconciliationScreen } from "@/features/collections/ui/reconciliation-screen";
import { hasCollectionsPermission } from "@/features/collections/config/permissions";
import { getSourceEvidenceWorksheet } from "@/features/collections/server/source-evidence";
import { SourceEvidenceScreen } from "@/features/collections/ui/source-evidence-screen";

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function CollectionsReconciliationPage({ searchParams }: { searchParams?: Search }) {
  const user = await requireCollectionsPage("VIEW_DASHBOARD");
  const query = await searchParams;
  const f = query?.filter;
  const filter = typeof f === "string" && RECONCILIATION_FILTERS.includes(f as ReconciliationFilter) ? f as ReconciliationFilter : "DIFFERENT";
  const postings = query?.sheet === "postings";
  const provenance = query?.sheet === "provenance";
  const manager = hasCollectionsPermission(user, "APPROVE_MONEY");
  const evidence = provenance ? await getSourceEvidenceWorksheet(await requireCollectionsPage("APPROVE_MONEY"), { accountId: typeof query?.accountId === "string" ? query.accountId : undefined, page: typeof query?.page === "string" ? Number(query.page) : 1, show: query?.show === "ALL" ? "ALL" : "NEEDS_EVIDENCE" }) : null;
  const postingQueue = postings ? await getPostingQueue(user) : null;
  const data = postings || provenance ? null : await getReconciliation(user, filter, typeof query?.page === "string" ? Number(query.page) : 1);
  return (
    <CollectionsFrame section="reconciliation" title="Reconciliation" description="Compare servicing balances against financial reports.">
      <nav className={styles.tabbar} aria-label="Reconciliation worksheets">
        <Link className={styles.button} aria-current={!postings && !provenance ? "page" : undefined} href="/collections/reconciliation">Balance comparison</Link>
        <Link className={styles.button} aria-current={postings ? "page" : undefined} href="/collections/reconciliation?sheet=postings">Posting verification</Link>
        {manager && <><Link className={styles.button} href="/collections/daily-close?view=receipts">Receipt close</Link><Link className={styles.button} href="/collections/reconciliation/customers">Customer identities</Link><Link className={styles.button} aria-current={provenance ? "page" : undefined} href="/collections/reconciliation?sheet=provenance">Source evidence</Link><Link className={styles.button} href="/collections/cutover-readiness">Cutover readiness</Link></>}
        {hasCollectionsPermission(user, "IMPORT") && <Link className={styles.button} href="/administration/data-migration">Migration center</Link>}
      </nav>
      {postingQueue ? <PostingQueue data={postingQueue} /> : evidence ? <SourceEvidenceScreen data={evidence} /> : data ? <ReconciliationScreen data={data} /> : null}
    </CollectionsFrame>
  );
}
