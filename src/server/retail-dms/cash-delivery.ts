import { getRetailSharedCashDraftIds } from "./shared-cash-terms";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { dealDocumentOrganization } from "@/server/deal-continuity/identities";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { canUseOwnDeals } from "@/server/policies/access";
import { evaluateUnifiedCrmCustomerReadPolicy } from "@/server/policies/unified-crm-customer-read";
import { canManageDeals } from "@/server/sales-documents/dashboard-operations";
import { matchCashDelivery } from "./cash-custody-history";
import { getRetailDmsAccess } from "./access";

export async function readRetailCashDelivery(actor: AuthenticatedUser, draftId: string) {
  const scope = await getRetailDmsAccess(actor);
  const customerScope = evaluateUnifiedCrmCustomerReadPolicy(actor).recordScope;
  if (!scope || !canUseOwnDeals(actor) || !customerScope) return null;
  const grants = await createEnterpriseCommandRepository().listCapabilityGrants(actor.id, scope.organizationId);
  if (!evaluateVehicleCapability({ actor, grants, locationId: scope.locationId, capability: "INVENTORY_UNIT_VIEW" }).allowed) return null;

  const shared = (await getRetailSharedCashDraftIds(actor, prisma, draftId)).length > 0;
  const context = await prisma.dealWorkflowContext.findFirst({
    where: {
      organizationId: scope.organizationId, draftId,
      customer: { organizationId: scope.organizationId, ...(!shared && customerScope.kind === "OWNER" ? { ownerUserId: customerScope.ownerUserId } : {}) },
      draft: { organizationId: dealDocumentOrganization(), pathway: "retail-sale", ...(shared || canManageDeals(actor) ? {} : { ownerUserId: actor.id }) },
      inventoryUnit: { organizationId: scope.organizationId, locationId: scope.locationId }
    },
    select: {
      customerId: true, vehicleId: true, draft: { select: { customerId: true } },
      inventoryUnit: { select: {
        vehicleId: true, retailCompletion: { select: {
          organizationId: true, locationId: true,
          events: {
            where: { organizationId: scope.organizationId, commandType: { in: ["AUTHORIZE_SALE", "COMPLETE_DELIVERY", "REQUEST_UNWIND", "APPROVE_UNWIND"] } },
            orderBy: { version: "desc" },
            select: { commandType: true, snapshot: true, actorUserId: true, actorUser: { select: { name: true } } }
          }
        } }
      } }
    }
  });
  const completion = context?.inventoryUnit?.retailCompletion;
  if (!context || !completion || completion.organizationId !== scope.organizationId || completion.locationId !== scope.locationId ||
      context.draft.customerId !== context.customerId || context.vehicleId !== context.inventoryUnit?.vehicleId) return null;
  return matchCashDelivery(completion.events, draftId, context.customerId);
}
