import type { Prisma } from "@prisma/client";
import { dealDocumentOrganization } from "@/server/deal-continuity/identities";

export type RetailScope = { userId: string; organizationId: string; locationId: string };

export function retailOwnedDraftWhere(scope: RetailScope): Prisma.DealDeskDraftWhereInput {
  return {
    ownerUserId: scope.userId,
    organizationId: dealDocumentOrganization(),
    continuity: { is: {
      organizationId: scope.organizationId,
      inventoryUnit: { is: { organizationId: scope.organizationId, locationId: scope.locationId } }
    } }
  };
}


export function retailVisibleDraftWhere(scope: RetailScope, sharedIds: string[]): Prisma.DealDeskDraftWhereInput {
  const { ownerUserId, ...store } = retailOwnedDraftWhere(scope);
  return { ...store, OR: [{ ownerUserId }, { pathway: "retail-sale", id: { in: sharedIds } }] };
}
