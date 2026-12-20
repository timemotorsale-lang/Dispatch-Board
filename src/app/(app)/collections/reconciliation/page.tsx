import Link from "next/link";
import styles from "@/features/collections/ui/collections.module.css";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getPostingQueue } from "@/features/collections/server/posting-verification";
import { PostingQueue } from "@/features/collections/ui/posting-verification";
import { getReconciliation } from "@/features/collections/server/reconciliation-service";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { ReconciliationScreen } from "@/features/collections/ui/reconciliation-screen";

type Search = Promise<Record<string, string | string[] | undefined>>;
const FILTERS = ["ALL", "DIFFERENT", "MATCHED", "NO_CONTRACT"] as const;

export default async function CollectionsReconciliationPage({ searchParams }: { searchParams?: Search }) {
  const user = await requireCollectionsPage("VIEW_DASHBOARD");
  const query = await searchParams;
  const f = query?.filter;
  const filter = typeof f === "string" && (FILTERS as readonly string[]).includes(f) ? (f as (typeof FILTERS)[number]) : "DIFFERENT";
  const postings = query?.sheet === "postings";
  const postingQueue = postings ? await getPostingQueue(user) : null;
  const data = postings ? null : await getReconciliation(user, filter);
  return (
    <CollectionsFrame section="reconciliation" title="Reconciliation" description="Does the app's shadow ledger match DealerCenter, account by account?">
      <nav className={styles.tabbar} aria-label="Reconciliation worksheets">
        <Link className={styles.button} aria-current={!postings ? "page" : undefined} href="/collections/reconciliation">Balance comparison</Link>
        <Link className={styles.button} aria-current={postings ? "page" : undefined} href="/collections/reconciliation?sheet=postings">Posting verification</Link>
      </nav>
      {postingQueue ? <PostingQueue data={postingQueue} /> : data ? <ReconciliationScreen data={data} /> : null}
    </CollectionsFrame>
  );
}
