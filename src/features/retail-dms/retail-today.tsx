import Link from "next/link";
import type { AuthenticatedUser } from "@/server/auth/store";
import { readRetailToday } from "@/server/retail-dms/today";
import styles from "@/app/(app)/retail/retail.module.css";

export async function RetailToday({ user }: { user: AuthenticatedUser }) {
  const today = await readRetailToday(user);
  if (!today) return null;
  const { actions, decisions } = today;
  return <>
    <section className={styles.queue} aria-labelledby="retail-next">
      <h2 id="retail-next">My next actions</h2>
      {actions.status === "rejected" ? <p>Saved deals are temporarily unavailable. Refresh to try again.</p> :
        !actions.value ? <p>Deal access is restricted for this account.</p> :
        actions.value.length === 0 ? <p>You have no in-progress deals linked to this store’s inventory.</p> :
        <><p>Your most recently updated in-progress deals at this store.</p>
          <ul>{actions.value.map(deal => <li key={deal.id}>
            <Link href={`/retail/deals/${encodeURIComponent(deal.id)}`} prefetch={false}>
              <strong>{deal.label} #{deal.number}</strong><span>{deal.buyer} · {deal.vehicle}</span>
              <span>{deal.blocker && <>{deal.blocker} · </>}Owner: {deal.owner}</span>
            </Link>
          </li>)}</ul></>}
    </section>
    {today.shared.status === "rejected" ? <p>Shared deal lookup is temporarily unavailable.</p> :
      Boolean(today.shared.value?.length) && <section className={styles.queue} aria-labelledby="retail-shared">
        <h2 id="retail-shared">Shared cash deals</h2>
        <ul>{today.shared.value?.map(deal => <li key={deal.id}>
          <Link href={`/retail/deals/${encodeURIComponent(deal.id)}`} prefetch={false}>
            <strong>Open shared deal #{deal.dealNumber}</strong><span>{deal.customerName} · {deal.vehicleReference}</span>
          </Link>
        </li>)}</ul>
      </section>}
    {decisions.status === "rejected" ? <p>Manager decisions are temporarily unavailable. Refresh to try again.</p> :
      decisions.value && <section className={styles.queue} aria-labelledby="retail-decisions">
        <h2 id="retail-decisions">Needs a decision</h2>
        {decisions.value.length === 0 ? <p>No sale approvals are awaiting your decision.</p> :
          <ul>{decisions.value.map(item => <li key={item.id}>
            <Link href={`/vehicles/retail-completion?completionId=${encodeURIComponent(item.id)}`} prefetch={false}>
              <strong>Review sale authorization · {item.stock}</strong>
              <span>Independent approver · Expires {new Intl.DateTimeFormat("en-US", {
                dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago"
              }).format(new Date(item.expiresAt))}</span>
            </Link>
          </li>)}</ul>}
      </section>}
  </>;
}
