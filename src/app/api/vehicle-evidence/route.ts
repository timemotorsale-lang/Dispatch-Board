import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { uploadVehicleEvidence } from "@/server/vehicle-360/service";
import { EvidenceRequestTooLarge, readEvidenceRequestJson } from "@/server/vehicle-360/request-body";

export async function POST(request: Request) {
  try { const actor = await getCurrentUser(); if (!actor) throw new Error("Authentication required."); return NextResponse.json(await uploadVehicleEvidence(actor, await readEvidenceRequestJson(request)), { status: 201 }); }
  catch (error) { const message = error instanceof Error ? error.message : "Evidence upload failed."; return NextResponse.json({ error: message }, { status: error instanceof EvidenceRequestTooLarge ? 413 : message === "Authentication required." ? 401 : message.startsWith("Vehicle capability required") ? 403 : error instanceof EnterpriseCommandConflictError ? 409 : message === "Vehicle was not found." ? 404 : 400 }); }
}
