import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { getShopPlanningDetail } from "@/server/shop-planning/service";
import { getROOverviewAccess } from "./ro-overview-access";

/** Existing audited concern entries, not inferred statuses from free-text notes. */
export async function readRecordedAdditionalConcerns(user: AuthenticatedUser, orderId: string) {
  const order = await getShopPlanningDetail(user, orderId);
  const access = await getROOverviewAccess(user, order);
  if (!access.overview) throw new Error("Concern history unavailable in this scope.");
  const rows = await prisma.enterpriseCommandLedger.findMany({
    where: { organizationId: order.organizationId, locationId: order.locationId, domain: "SHOP_OPERATIONS",
      subjectType: "REPAIR_ORDER", subjectId: order.id, commandType: "RECORD_ADDITIONAL_INTAKE_CONCERN", status: "SUCCEEDED" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100,
    select: { id: true, createdAt: true, resultSnapshot: true, actorUser: { select: { name: true } } },
  });
  const seen = new Set<string>();
  return rows.flatMap(row => {
    const record = row.resultSnapshot;
    if (!record || typeof record !== "object" || Array.isArray(record) || record.id !== order.id ||
      typeof record.recordedConcern !== "string" || !record.recordedConcern.trim() || seen.has(record.recordedConcern)) return [];
    seen.add(record.recordedConcern);
    return [{ id: row.id, recordedAt: row.createdAt, concern: record.recordedConcern, recordedBy: row.actorUser.name }];
  });
}
