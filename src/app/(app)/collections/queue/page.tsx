import { parseQueueContext } from "@/features/collections/domain/queue-navigation";
import { getAssignedStaffQueue, getQueue } from "@/features/collections/server/account-service";
import { CollectionsError, collectionsQueueRestriction, hasCollectionsPermission } from "@/features/collections/config/permissions";
import { requireCurrentUser } from "@/server/auth/current-user";
import styles from "@/features/collections/ui/collections.module.css";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { QueueScreen } from "@/features/collections/ui/queue-screen";

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function CollectionsQueuePage({ searchParams }: { searchParams?: Search }) {
  const user = await requireCurrentUser();
  const restriction = collectionsQueueRestriction(user);
  if (restriction) {
    const assigned = await getAssignedStaffQueue(user).catch((error: unknown) => {
      if (!(error instanceof CollectionsError) || error.status !== 403) throw error;
      return error.message;
    });
    if (typeof assigned === "string") {
      return <CollectionsFrame section="queue" title="Today's collections queue"><p role="status">{assigned}</p></CollectionsFrame>;
    }
    const dateTime = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" });
    return <CollectionsFrame section="queue" title="Today's collections queue" description="Assigned accounts only">
      <p role="status">{restriction} This limited view cannot update accounts.</p>
      {assigned.length === 100 && <p>Showing the first 100 assigned accounts.</p>}
      {assigned.length > 0 ? <ul className={styles.callList} aria-label="Your assigned collections accounts">
        {assigned.map(item => <li key={item.id} className={`${styles.callRow} ${styles.staffQueueRow}`}>
          <div><strong>{item.buyerNameRaw}</strong><div className={styles.callSub}>{item.vehicleDescriptionRaw ?? "Vehicle not listed"}</div></div>
          <div>{item.daysPastDue > 0 ? `${item.daysPastDue} days past due` : "Current"}</div>
          <div>{item.nextActionAt ? <time dateTime={item.nextActionAt.toISOString()}>{dateTime.format(item.nextActionAt)} Central</time> : "No follow-up scheduled"}</div>
        </li>)}
      </ul> : <p className={styles.empty}>No open collections accounts are assigned to you.</p>}
    </CollectionsFrame>;
  }
  const query = (await searchParams) ?? {};
  const value = (key: string) => (typeof query[key] === "string" ? (query[key] as string) : "");
  const { tab, page, ...filters } = parseQueueContext(value);
  const queue = await getQueue(user, { tab, page, ...filters }).catch((error: unknown) => {
    if (!(error instanceof CollectionsError) || error.status !== 403) throw error;
    return error.message;
  });
  if (typeof queue === "string") return <CollectionsFrame section="queue" title="Today's collections queue"><p role="status">{queue}</p></CollectionsFrame>;
  return (
    <CollectionsFrame section="queue" title="Today's collections queue" description="Broken promises first, then reported payments not found, then the most days past due.">
      <QueueScreen tab={queue.tab} counts={queue.counts} rows={queue.rows} totalRows={queue.totalRows} filters={filters} lastImport={queue.lastImport} importedToday={queue.importedToday} summary={queue.summary} canImport={hasCollectionsPermission(user, "IMPORT")} collectors={queue.collectors} currentUserId={user.id} page={queue.page} pages={queue.pages} pageSize={queue.pageSize} />
    </CollectionsFrame>
  );
}
