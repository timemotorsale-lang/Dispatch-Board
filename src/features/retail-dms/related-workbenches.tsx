import Link from "next/link";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { prisma } from "@/server/db/client";
import { canUseOwnDeals } from "@/server/policies/access";
import { getRetailDmsAccess } from "@/server/retail-dms/access";
import { getRetailSharedCashDraftIds } from "@/server/retail-dms/shared-cash-terms";
import { retailVisibleDraftWhere } from "@/server/retail-dms/workbench-scope";
import styles from "@/app/(app)/retail/retail.module.css";

type RecordContext = { customerId: string } | { inventoryUnitId: string; vehicleId: string };

export async function RelatedWorkbenches({ user, context }: { user: AuthenticatedUser; context: RecordContext }) {
  if (!canUseOwnDeals(user) || !resolveCrmNextAccess(user, { ownDeals: true }).allowed) return null;
  const scope = await getRetailDmsAccess(user);
  if (!scope) return null;
  const match = "customerId" in context
    ? { customerId: context.customerId, continuity: { is: { customerId: context.customerId } } }
    : { status: "IN_PROGRESS", continuity: { is: { inventoryUnitId: context.inventoryUnitId, vehicleId: context.vehicleId } } };
  const deals = await prisma.$transaction(async db => {
    const sharedIds = await getRetailSharedCashDraftIds(user, db);
    return db.dealDeskDraft.findMany({
    where: { AND: [retailVisibleDraftWhere(scope, sharedIds), match] },
    select: { id: true, dealNumber: true, vehicleReference: true },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 10
    });
  }, { isolationLevel: "RepeatableRead" }).catch(() => null);
  if (!deals) return <p role="status">Retail deal lookup is unavailable. Refresh to retry.</p>;
  if (!deals.length) return null;
  return <nav aria-label="Related retail deals" className={styles.queue}>
    <h2>Resume a retail deal</h2>
    <ul>{deals.map(deal => <li key={deal.id}>
      <Link href={`/retail/deals/${encodeURIComponent(deal.id)}`} prefetch={false}>
        Open deal #{deal.dealNumber} · {deal.vehicleReference}
      </Link>
    </li>)}</ul>
  </nav>;
}
