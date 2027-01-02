import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { INVENTORY_FORMS, type InventoryForm } from "@/lib/inventory-forms-catalog";
import { renderBlankInventoryFormsPdf } from "@/lib/inventory-forms-pdf";
import { InventoryFormsError, formsById, selection } from "./domain";
import { formRestriction } from "./output-policy";

const organizationId = INITIAL_ORGANIZATION.id;
const fields = ["year", "make", "model", "color", "vin", "stockNumber", "odometer", "location", "acquisitionDate"];
function requireActor(actor: AuthenticatedUser | null) {
  if (!actor?.isActive) throw new InventoryFormsError("Sign in to use Forms & Documents.", 401);
  return actor;
}
export function parseBlankFormsRequest(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new InventoryFormsError("Review the blank preview request.");
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some(key => key !== "ids" && key !== "fillable") || (raw.fillable !== undefined && typeof raw.fillable !== "boolean"))
    throw new InventoryFormsError("Blank previews accept only selected forms and an optional editable-PDF preference.");
  const forms = selection(raw.ids).map(id => formsById.get(id)!);
  if (forms.some(form => !isNative(form))) throw new InventoryFormsError("Only TMS native templates can be previewed here. Use the official source or owning workflow for other forms.", 409);
  return { forms, fillable: raw.fillable === true };
}
function isNative(form: InventoryForm) {
  return form.status === "ready" && !form.sourceUrl;
}
export async function readBlankInventoryFormsAccess(actor: AuthenticatedUser | null) {
  const user = requireActor(actor);
  const [grants, flags] = await Promise.all([
    prisma.vehicleCapabilityGrant.findMany({ where: { organizationId, userId: user.id }, select: { capability: true, constraints: true, effect: true, locationId: true, validFrom: true, validTo: true } }),
    prisma.vehicleOperationsFeatureFlag.findMany({ where: { organizationId } }),
  ]);
  // A blank template has no vehicle, resource owner or location. Do not borrow a
  // location/owner-scoped grant from an arbitrary inventory record.
  const now = new Date();
  const permit = (capability: VehicleCapability, requestedFields = fields) => evaluateVehicleCapability({ actor: user, capability, grants, locationId: null, requestedFields, now }).allowed;
  const canRender = permit("INVENTORY_UNIT_VIEW") && permit("VEHICLE_OPERATIONS_VIEW") && permit("VEHICLE_OUTPUT_CREATE") &&
    evaluateVehicleOperationsFeature(flags, "ENTERPRISE_COMMANDS", user.id, null).executable;
  return { canRender, unavailable: Object.fromEntries(INVENTORY_FORMS.flatMap(form => {
    if (!isNative(form)) return [];
    const reason = formRestriction(form, permit);
    return reason ? [[form.id, reason] as const] : [];
  })) };
}
export async function generateBlankInventoryForms(actor: AuthenticatedUser | null, request: unknown) {
  const user = requireActor(actor);
  const { forms, fillable } = parseBlankFormsRequest(request);
  const access = await readBlankInventoryFormsAccess(user);
  if (!access.canRender) throw new InventoryFormsError("Blank document output is paused or outside your access.", 403);
  const restriction = forms.map(form => access.unavailable[form.id]).find(Boolean);
  if (restriction) throw new InventoryFormsError(restriction, 403);
  return renderBlankInventoryFormsPdf(forms, { fillable });
}
