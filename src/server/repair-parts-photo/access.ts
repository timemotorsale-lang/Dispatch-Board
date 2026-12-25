import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { PhotoPartsError } from "./domain";

export async function authorizePhotoAnalysis(actor: AuthenticatedUser | null, repairOrderId: string) {
  if (!actor) throw new PhotoPartsError("Sign in to use photo analysis.", 401);
  if (!repairOrderId || repairOrderId.length > 128) throw new PhotoPartsError("Select a repair order.");
  const organizationId = INITIAL_ORGANIZATION.id;
  const grants = await createEnterpriseCommandRepository().listCapabilityGrants(actor.id, organizationId);
  const can = (capability: VehicleCapability, locationId: string | null) => evaluateVehicleCapability({ actor, capability, grants, locationId }).allowed;
  if (!can("PARTS_VIEW", null) || !can("REPAIR_ORDER_VIEW", null)) throw new PhotoPartsError("Your role cannot use parts tools.", 403);
  const order = await prisma.repairOrder.findFirst({ where: { id: repairOrderId, organizationId }, select: { locationId: true, closedAt: true } });
  if (!order || !can("PARTS_VIEW", order.locationId) || !can("REPAIR_ORDER_VIEW", order.locationId)) throw new PhotoPartsError("This repair order is unavailable for your role or location.", 404);
  if (order.closedAt || !can("PARTS_MANAGE", order.locationId)) throw new PhotoPartsError(order.closedAt ? "This repair order is closed." : "Your role cannot manage parts at this location.", 403);
}
