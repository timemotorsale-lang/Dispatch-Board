import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { getRepairOrderDetail } from "@/server/repair-order/service";
import { getRegistryVehicleCatalogEvidence } from "@/server/vehicle-registry/service";
import { getRepairOrderDiagnosticsBridge } from "@/server/diagnostics/service";
import { isGeneralManager } from "@/server/policies/access";
import { decodeVinWithNhtsa } from "@/server/vehicle-identification/nhtsa";
import { getNhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";
import { verifiedCatalogConfiguration } from "@/server/vehicle-identification/nhtsa-model-alias";

const headers = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return json({ error: "Authentication required." }, 401);
  const mode = new URL(request.url).searchParams.get("mode") ?? "context";
  if (!["context", "decode", "safety", "diagnostics"].includes(mode)) return json({ error: "Unknown research action." }, 400);
  try {
    const order = await getRepairOrderDetail(actor, (await params).id);
    const vehicle = await getRegistryVehicleCatalogEvidence(actor, order.vehicle.id);
    if (!vehicle || vehicle.mergedIntoVehicleId) return json({ error: "Canonical vehicle unavailable. Review the vehicle record before researching." }, 409);
    const vin = vehicle.vinState === "VALID" && !vehicle.duplicateKey && /^[A-HJ-NPR-Z0-9]{17}$/.test(vehicle.vin ?? "") ? vehicle.vin : null;
    const identity = { year: vehicle.year, make: vehicle.make, model: vehicle.model };
    if (mode === "context") return json({ repairOrderId: order.id, vehicleId: vehicle.id, identity, vin, vehicleVersion: vehicle.version, canReviewRecall: isGeneralManager(actor) });
    // Never accept a caller-supplied vehicle, VIN, model, or customer concern.
    // Reject a stale drawer if the canonical identity changed since opening.
    const query = new URL(request.url).searchParams;
    if (query.get("version") !== String(vehicle.version) || query.get("vehicleId") !== vehicle.id) return json({ error: "Vehicle identity changed. Close and reopen Vehicle Research." }, 409);
    if (mode === "decode") {
      if (!vin) return json({ error: "A valid, nonduplicate VIN is required. Correct the vehicle record first." }, 409);
      const data = await decodeVinWithNhtsa(vin);
      return json({ data });
    }
    if (mode === "diagnostics") return json({ data: await getRepairOrderDiagnosticsBridge(actor, order.id) });
    if (!identity.year || !identity.make || !identity.model) return json({ error: "Record the vehicle year, make and model before searching campaigns or bulletins." }, 409);
    const model = { year: identity.year, make: identity.make, model: identity.model };
    return json({ data: await getNhtsaSafetyIntelligence({ ...model, concern: order.serviceVisit.concernSummary, verifiedConfiguration: verifiedCatalogConfiguration(model, vehicle), refresh: query.get("refresh") === "1" }) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("Vehicle capability required:") || message === "Repair order was not found." || message === "Authentication required.") return json({ error: "Research unavailable for this repair order or role." }, 403);
    return json({ error: "Research source unavailable. Retry or open the official NHTSA resource." }, 503);
  }
}
