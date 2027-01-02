import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { canUseOwnDeals, isManager } from "@/server/policies/access";
import { getRetailDmsAccess } from "./access";
import { getRetailSharedCashDraftIds } from "./shared-cash-terms";
import { retailOwnedDraftWhere, retailVisibleDraftWhere } from "./workbench-scope";
import { savedDealSummary } from "@/lib/deal-saved-summary";
import { record } from "@/lib/deal-dashboard-enterprise";
import { isDealUnwindPending } from "@/lib/saved-deal-status";
import { RETAIL_FINANCE_PATHWAYS, RETAIL_PRODUCT_PATHWAYS } from "@/features/retail-dms/routes";

type Scope = NonNullable<Awaited<ReturnType<typeof getRetailDmsAccess>>>;

export type RetailWorkArea = "financing" | "products";

async function ownActions(user: AuthenticatedUser, scope: Scope, area?: RetailWorkArea) {
  if (!resolveCrmNextAccess(user, { ownDeals: true }).allowed || !canUseOwnDeals(user)) return null;
  const deals = await prisma.dealDeskDraft.findMany({
    where: { ...retailOwnedDraftWhere(scope), status: area === "products" ? "IN_PROGRESS" : { in: ["IN_PROGRESS", "PENDING"] },
      ...(area === "financing" ? { pathway: { in: Object.keys(RETAIL_FINANCE_PATHWAYS) } } : area === "products" ? { pathway: { in: [...RETAIL_PRODUCT_PATHWAYS] } } : {}) },
    select: {
      id: true, dealNumber: true, customerId: true, customerName: true, vehicleReference: true,
      updatedAt: true, pathway: true, snapshot: true, revision: true, status: true, statusHistory: true,
      continuity: { select: { customerId: true, vehicleId: true, inventoryUnit: { select: { vehicleId: true } } } }
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 10
  });
  return deals.flatMap(deal => {
    const context = deal.continuity;
    if (!context?.inventoryUnit || deal.customerId !== context.customerId ||
        context.vehicleId !== context.inventoryUnit.vehicleId) return [];
    const snapshot = record(deal.snapshot);
    return [{ id: deal.id, number: deal.dealNumber, buyer: deal.customerName, pathway: deal.pathway,
      termsError: savedDealSummary({ ...deal, status: undefined, updatedAt: deal.updatedAt.toISOString(), snapshot }).error,
      pending: deal.status === "PENDING", unwindPending: isDealUnwindPending(deal.status, deal.statusHistory),
      vehicle: deal.vehicleReference, updatedAt: deal.updatedAt, owner: user.name }];
  });
}

async function managerDecisions(user: AuthenticatedUser, scope: Scope) {
  if (!isManager(user) || scope.organizationId !== INITIAL_ORGANIZATION.id) return null;
  const repo = createEnterpriseCommandRepository();
  const grants = await repo.listCapabilityGrants(user.id, scope.organizationId);
  const now = new Date();
  const policy = { actor: user, grants, now, locationId: scope.locationId };
  const readable = [null, scope.locationId].every(locationId => ["inventoryNumber", "saleAuthorizationSnapshot"].every(field => evaluateVehicleCapability({
    ...policy, locationId, capability: "INVENTORY_UNIT_VIEW", requestedFields: [field]
  }).allowed));
  if (!readable) return null;
  const flags = await repo.listFeatureFlags(scope.organizationId);
  if (!evaluateVehicleOperationsFeature(flags, "RETAIL_INVENTORY", user.id, scope.locationId).executable) return null;
  const pending = await prisma.inventoryRetailCompletion.findMany({
    where: { organizationId: scope.organizationId, locationId: scope.locationId, stage: "SALE_AUTHORIZATION",
      inventoryUnit: { organizationId: scope.organizationId, locationId: scope.locationId } },
    select: { id: true, ownerUserId: true, saleAuthorizationSnapshot: true, inventoryUnit: { select: { inventoryNumber: true } } },
    orderBy: [{ targetAt: "asc" }, { id: "asc" }]
  });
  return pending.flatMap(item => {
    const request = item.saleAuthorizationSnapshot;
    if (!request || typeof request !== "object" || Array.isArray(request)) return [];
    const { expiresAt, requesterUserId, exactPriceCents } = request;
    if (typeof requesterUserId !== "string" || !requesterUserId || requesterUserId === user.id ||
        typeof exactPriceCents !== "number" || !Number.isSafeInteger(exactPriceCents) || exactPriceCents <= 0 ||
        typeof expiresAt !== "string" || !(Date.parse(expiresAt) > now.getTime())) return [];
    const release = evaluateVehicleCapability({ ...policy, capability: "INVENTORY_RELEASE_MANAGE",
      amountCents: exactPriceCents, resourceOwnerUserId: item.ownerUserId, priorActorUserId: requesterUserId });
    return release.allowed ? [{ id: item.id, stock: item.inventoryUnit.inventoryNumber, expiresAt }] : [];
  });
}

async function sharedActions(user: AuthenticatedUser, scope: Scope) {
  if (process.env.RETAIL_DMS_SHARED_CASH_TERMS !== "on" || !resolveCrmNextAccess(user, { ownDeals: true }).allowed) return null;
  return prisma.$transaction(async db => {
    const ids = await getRetailSharedCashDraftIds(user, db);
    if (!ids.length) return null;
    const deals = await db.dealDeskDraft.findMany({
      where: { AND: [retailVisibleDraftWhere(scope, ids), { ownerUserId: { not: user.id } }], status: "IN_PROGRESS" },
      select: { id: true, dealNumber: true, customerName: true, vehicleReference: true, updatedAt: true, ownerUserId: true },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 10
    });
    const owners = await db.user.findMany({ where: { id: { in: [...new Set(deals.map(deal => deal.ownerUserId))] } }, select: { id: true, name: true } });
    const names = new Map(owners.map(owner => [owner.id, owner.name]));
    return deals.map(deal => ({ ...deal, owner: names.get(deal.ownerUserId) }));
  }, { isolationLevel: "RepeatableRead" });
}

export async function readRetailToday(user: AuthenticatedUser, area?: RetailWorkArea) {
  const scope = await getRetailDmsAccess(user);
  if (!scope) return null;
  const [actions, decisions, shared] = await Promise.allSettled([ownActions(user, scope, area), area ? null : managerDecisions(user, scope), sharedActions(user, scope)]);
  return { actions, decisions, shared };
}
