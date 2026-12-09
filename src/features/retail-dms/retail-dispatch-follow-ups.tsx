import Link from "next/link";

import { WORKDAY_ACTIVITY_TIME_ZONE } from "@/lib/workday-activity";
import type { AuthenticatedUser } from "@/server/auth/store";
import { readRetailDispatchFollowUps } from "@/server/retail-dms/dispatch-follow-ups";

const dueDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium", timeStyle: "short", timeZone: WORKDAY_ACTIVITY_TIME_ZONE
});

export async function RetailDispatchFollowUps({ actor }: { actor: AuthenticatedUser }) {
  let result;
  try {
    result = await readRetailDispatchFollowUps(actor);
  } catch {
    return <p role="status">Dispatch follow-ups are unavailable. <Link href="/my-tasks">Open My Tasks</Link></p>;
  }
  if (!result) return null;
  const now = result.asOf;

  return (
    <section aria-labelledby="retail-dispatch-follow-ups">
      <h2 id="retail-dispatch-follow-ups">My appointment follow-ups</h2>
      {result.tasks.length ? (
        <ul>
          {result.tasks.map(task => (
            <li key={task.id}>
              <Link href={`/tasks/${encodeURIComponent(task.id)}`}>{task.title}</Link>
              {" · "}{task.status.toLowerCase().replaceAll("_", " ")}
              {" · "}{task.dueAt.getTime() < now ? "Overdue" : "Due"}{" "}
              <time dateTime={task.dueAt.toISOString()}>{dueDate.format(task.dueAt)}</time>
            </li>
          ))}
        </ul>
      ) : <p>You have no open follow-ups from completed retail appointments.</p>}
      {result.hasMore && <Link href="/my-tasks">View all my tasks</Link>}
    </section>
  );
}
