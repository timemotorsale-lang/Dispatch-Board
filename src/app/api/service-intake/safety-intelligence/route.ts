import { NextResponse } from "next/server";

import { getCurrentUser } from "@/server/auth/current-user";
import { catalogModelVariants, resolveCatalogModel, verifiedCatalogConfiguration } from "@/server/vehicle-identification/nhtsa-model-alias";
import { getRegistryVehicleCatalogEvidence } from "@/server/vehicle-registry/service";
import { getNhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUser();
    if (!actor) throw new Error("Authentication required.");
    const value = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Safety intelligence request must be an object.");
    const identity = { make: typeof value.make === "string" ? value.make : "", model: typeof value.model === "string" ? value.model : "", year: Number(value.year) };
    let verifiedConfiguration: string | null = null;
    if (catalogModelVariants(identity).length && typeof value.vehicleId === "string" && value.vehicleId.trim()) {
      // A missing or unauthorized record cannot provide configuration evidence. Exact research remains available.
      const vehicle = await getRegistryVehicleCatalogEvidence(actor, value.vehicleId).catch(() => null);
      verifiedConfiguration = verifiedCatalogConfiguration(identity, vehicle);
    }
    if (value.catalogVariant !== undefined && typeof value.catalogVariant !== "string") throw new Error("Invalid catalog variant.");
    if (value.expectedVerifiedVariant !== undefined && (typeof value.expectedVerifiedVariant !== "string" || value.expectedVerifiedVariant !== verifiedConfiguration)) throw new Error("VIN-derived configuration changed or is unavailable. Refresh vehicle intelligence before searching.");
    resolveCatalogModel({ ...identity, catalogVariant: value.catalogVariant as string | undefined, verifiedConfiguration });
    return NextResponse.json({ safetyIntelligence: await getNhtsaSafetyIntelligence({ ...identity, concern: typeof value.concern === "string" ? value.concern : "", refresh: value.refresh === true, search: typeof value.search === "string" ? value.search : undefined, catalogVariant: value.catalogVariant as string | undefined, verifiedConfiguration }) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Vehicle safety intelligence is unavailable.";
    return NextResponse.json({ error: message }, { status: message === "Authentication required." ? 401 : 400 });
  }
}
