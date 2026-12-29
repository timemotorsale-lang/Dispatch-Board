import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { reversePartsOutcome } from "@/server/service-close-parts/usage-reversal";

export async function POST(request: Request) {
  try {
    return NextResponse.json(await reversePartsOutcome(await getCurrentUser(), await request.json().catch(() => null)), { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Parts correction request failed.";
    return NextResponse.json({ error: message }, { status: message === "Authentication required." ? 401 : message.startsWith("Vehicle capability required") ? 403 : error instanceof EnterpriseCommandConflictError ? 409 : 400 });
  }
}
