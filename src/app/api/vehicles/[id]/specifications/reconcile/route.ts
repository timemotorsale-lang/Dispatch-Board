import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { reconcileRegistryVehicleSpecifications } from "@/server/vehicle-registry/service";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const result = await reconcileRegistryVehicleSpecifications(await getCurrentUser(), (await context.params).id, await request.json().catch(() => null));
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Vehicle specification reconciliation failed.";
    const status = message === "Authentication required." ? 401 : message.startsWith("Vehicle capability required") || message.includes("mutations are not enabled") ? 403 : error instanceof EnterpriseCommandConflictError ? 409 : message === "Vehicle was not found." ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
