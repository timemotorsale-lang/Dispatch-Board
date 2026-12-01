import { NextResponse } from "next/server";

import { readReturningCustomerContext } from "@/server/crm-next/returning-customer-context";
import { getCurrentUser } from "@/server/auth/current-user";
import { claimsWorkspaceDependencies } from "@/server/claims-workspace/repository-factory";
import {
  CLAIMS_WORKSPACE_ERROR_CONTRACT_VERSION,
  ClaimsWorkspaceError,
  canWorkInsuranceClaims,
  createInsuranceClaim,
  getClaimsDeskReadModel
} from "@/server/claims-workspace/service";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const liveClaimsHeaders = {
  "Cache-Control": "no-store, max-age=0"
};

function statusForCode(code: string | undefined) {
  if (code === "AUTHENTICATION_REQUIRED") return 401;
  if (code === "CLAIM_INVALID") return 400;
  return 500;
}

function errorResponse(error: unknown) {
  const code = error instanceof ClaimsWorkspaceError ? error.code : undefined;
  return NextResponse.json({
    code,
    contractVersion: CLAIMS_WORKSPACE_ERROR_CONTRACT_VERSION,
    error: error instanceof ClaimsWorkspaceError ? error.message : "Insurance claim workflow is temporarily unavailable.",
    retryable: error instanceof ClaimsWorkspaceError ? error.retryable : false
  }, { status: statusForCode(code) });
}

export async function GET() {
  try {
    return NextResponse.json(await getClaimsDeskReadModel(await getCurrentUser(), await claimsWorkspaceDependencies()), {
      headers: liveClaimsHeaders
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  const payload = await request.json().catch(() => null);
  try {
    const user = await getCurrentUser();
    let afterSaleSubject: { customerId: string; vehicleId?: string } | undefined;
    if (payload?.afterSaleCustomerId !== undefined || payload?.afterSaleVehicleId !== undefined) {
      if (!user || !canWorkInsuranceClaims(user) || typeof payload.afterSaleCustomerId !== "string" ||
        (payload.afterSaleVehicleId !== undefined && typeof payload.afterSaleVehicleId !== "string")) {
        throw new ClaimsWorkspaceError("CLAIM_INVALID", "Open the verified customer again before starting this claim.");
      }
      const context = await readReturningCustomerContext(user, payload.afterSaleCustomerId, payload.afterSaleVehicleId);
      const normalize = (value: unknown) => typeof value === "string" ? value.trim().toUpperCase() : "";
      if (!context || normalize(payload.customerName) !== normalize(context.customerName) ||
        (payload.afterSaleVehicleId && (!context.vehicle?.vin || normalize(payload.vehicleVin) !== normalize(context.vehicle.vin)))) {
        throw new ClaimsWorkspaceError("CLAIM_INVALID", "The customer or VIN no longer matches the selected record. Reopen After-sale support and choose the correct vehicle.");
      }
      afterSaleSubject = { customerId: context.customerId, ...(context.vehicle ? { vehicleId: context.vehicle.id } : {}) };
    }
    const result = await createInsuranceClaim(user, payload ?? {}, { ...await claimsWorkspaceDependencies(), afterSaleSubject });
    return NextResponse.json(result, { headers: liveClaimsHeaders, status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
