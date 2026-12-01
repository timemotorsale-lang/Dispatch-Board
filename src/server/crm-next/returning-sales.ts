import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { requireOwnDealUser } from "@/server/deal-continuity/own-deal-access";
import { dealOrganization } from "@/server/deal-continuity/identities";

export async function readUsableLinkedVehicles(vehicles: { id: string; label: string }[]) {
  if (!vehicles.length) return [];
  const available = await prisma.vehicle.findMany({ where: {
    id: { in: [...new Set(vehicles.map(item => item.id))] },
    organizationId: dealOrganization(), status: "ACTIVE", mergedIntoVehicleId: null,
  }, select: { id: true } });
  const active = new Set(available.map(item => item.id));
  return vehicles.filter(item => active.has(item.id)).map(({ id, label }) => ({ id, label }));
}

export type ReturningSale = { id: string; number: number; vehicleId: string | null; vehicleLabel: string; pathway: string };

export async function readReturningSales(actor: AuthenticatedUser, customerId: string): Promise<ReturningSale[]> {
  const user = requireOwnDealUser(actor);
  const organizationId = dealOrganization();
  const sales = await prisma.dealDeskDraft.findMany({
    where: { organizationId, ownerUserId: user.id, customerId, status: "SOLD",
      pathway: { in: ["retail-sale", "outside-finance-one-pay", "finance", "lease-to-own", "bhph", "wholesale"] } },
    select: { id: true, dealNumber: true, pathway: true, vehicleReference: true, snapshot: true,
      continuity: { select: { vehicleId: true, customerId: true, organizationId: true } } },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 25,
  });
  const choices = sales.map(sale => {
    const snapshot = sale.snapshot;
    const recordedId = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot["desk:soldVehicleId"] : null;
    const context = sale.continuity;
    const contextId = context?.customerId === customerId && context.organizationId === organizationId ? context.vehicleId : null;
    return { id: sale.id, number: sale.dealNumber, pathway: sale.pathway, vehicleLabel: sale.vehicleReference,
      vehicleId: typeof recordedId === "string" && recordedId.length ? recordedId : contextId };
  });
  const ids = [...new Set(choices.flatMap(item => item.vehicleId ? [item.vehicleId] : []))];
  const vehicles = ids.length ? await prisma.vehicle.findMany({
    where: { id: { in: ids }, organizationId, mergedIntoVehicleId: null, status: "ACTIVE" },
    select: { id: true },
  }) : [];
  const valid = new Set(vehicles.map(vehicle => vehicle.id));
  return choices.map(choice => ({ ...choice, vehicleId: choice.vehicleId && valid.has(choice.vehicleId) ? choice.vehicleId : null }));
}
