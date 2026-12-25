import Link from "next/link";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { getOwnershipExceptions } from "@/features/collections/server/servicing-workbench";
import styles from "@/features/collections/ui/collections.module.css";

export default async function OwnershipPage() {
  const user = await requireCollectionsPage("EDIT_SETTINGS");
  const d = await getOwnershipExceptions(user);
  return <CollectionsFrame section="servicing" title="Work ownership exceptions" description="Review unavailable collectors and missing Dispatch reminders. No existing task is discarded.">
    <p><Link href="/collections/servicing">Back to servicing</Link> · {d.workerCount} eligible Collections staff · {d.managerCount} eligible managers</p>
    {!d.managerCount && <p role="alert" className={styles.warning}>No eligible manager is available for unassigned accounts. Review staff roles and location access.</p>}
    <section className={styles.card2}><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Account</th><th>Exception</th><th>Next action</th></tr></thead><tbody>{d.rows.map(row => <tr key={row.id}><td>{row.buyerName}<br/><small>{row.dealNumber}</small></td><td>{row.collectorUnavailable && <div>Assigned collector no longer eligible</div>}{row.missingReminder && <div>Scheduled follow-up has no open Dispatch task</div>}{row.tasks.map(t => <div key={t.id}><Link href={`/tasks/${t.id}`}>{t.reason.replaceAll("_", " ")}</Link> – task owner no longer eligible{!t.managed && " — reassign directly in Dispatch"}</div>)}</td><td><Link className={styles.button} href={`/collections/accounts/${row.id}?view=details&sheet=account`}>Review account / assign collector</Link>{row.missingReminder && <> <Link href={`/collections/accounts/${row.id}?view=overview#follow-up`}>Review follow-up</Link></>}</td></tr>)}</tbody></table></div>{!d.rows.length && <p className={styles.empty}>No unresolved ownership exceptions.</p>}</section>
  </CollectionsFrame>;
}
