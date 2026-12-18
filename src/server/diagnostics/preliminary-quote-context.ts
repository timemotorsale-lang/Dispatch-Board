import type { AuthenticatedUser } from "@/server/auth/store";
import { getRepairOrderCreateOptions } from "@/server/repair-order/service";
import { normalizeLaborGuideDetails, quoteVehicleLabel } from "@/lib/labor-guide-quote-context";

/** The same read scope as service intake; verify references rather than trusting client-provided record IDs. */
export async function assertPreliminaryQuoteContext(user: AuthenticatedUser, content: unknown, load = getRepairOrderCreateOptions) {
  if (!content || typeof content !== "object" || !("manual" in content)) return;
  const manual = content.manual;
  if (!manual || typeof manual !== "object" || !("customerId" in manual || "vehicleId" in manual)) return;
  const details = normalizeLaborGuideDetails(manual);
  const options = await load(user);
  if (details.customerId) {
    const customer = options.customers.find(item => item.id === details.customerId);
    if (!customer || customer.displayName !== details.customer) throw new Error("The linked customer is unavailable or has changed. Select the customer again.");
  }
  if (details.vehicleId) {
    const vehicle = options.vehicles.find(item => item.id === details.vehicleId);
    if (!vehicle || quoteVehicleLabel(vehicle) !== details.vehicle || (vehicle.vin ?? "") !== details.vin) throw new Error("The linked vehicle is unavailable or has changed. Select the vehicle again.");
  }
}
