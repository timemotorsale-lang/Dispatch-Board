import type { InventoryForm } from "@/lib/inventory-forms-catalog";
import type { VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";

export function formRestricted(form: InventoryForm) {
  return form.sensitivity === "restricted" || ["Sourcing & appraisal", "Cost & valuation"].includes(form.category);
}
export function formRestriction(form: InventoryForm, permit: (capability: VehicleCapability, requestedFields?: string[]) => boolean) {
  return formRestricted(form) && (!permit("VEHICLE_OUTPUT_RESTRICTED") ||
    ((["Sourcing & appraisal", "Cost & valuation", "Acquisition & purchase"].includes(form.category) || ["mechanical-estimate", "body-estimate"].includes(form.id)) &&
      !permit("INVENTORY_COST_VIEW", ["cost"]))) ? "Restricted output requires authorized access." : null;
}
