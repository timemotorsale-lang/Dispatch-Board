import Link from "next/link";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getCutoverReadiness } from "@/features/collections/server/cutover-readiness";
import { CutoverReadinessScreen } from "@/features/collections/ui/cutover-readiness-screen";
import styles from "@/features/collections/ui/collections.module.css";

export default async function ReadinessPage() {
  const user = await requireCollectionsPage("APPROVE_MONEY");
  const data = await getCutoverReadiness(user);
  return <CollectionsFrame section="servicing" title="Parallel-run readiness" description="Review reconciliation coverage and supporting approvals. The existing financial system stays authoritative; no action here activates cutover.">
    <div className={styles.actions}><Link className={styles.button} href="/collections/servicing">Servicing</Link><Link className={styles.button} href="/collections/reconciliation">Reconciliation</Link><Link className={styles.button} href="/collections/daily-close">Daily close</Link><Link className={styles.button} href="/collections/migration-readiness">Migration readiness</Link><Link className={`${styles.button} ${styles.primary}`} href="/collections/cutover-packet">Cutover planning packet</Link></div>
    <CutoverReadinessScreen data={data} />
  </CollectionsFrame>;
}
