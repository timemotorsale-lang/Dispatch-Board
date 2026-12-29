import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { PartsQuoteError } from "@/server/repair-parts-quotes/domain";
import { correctRepairPartNeed } from "@/server/repair-parts-quotes/need-corrections";

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "Part demand update failed.";
  return NextResponse.json({ error: message }, { status: error instanceof PartsQuoteError ? error.status : message === "Authentication required." ? 401 : error instanceof EnterpriseCommandConflictError ? 409 : 400 });
}

type Context = { params: Promise<{ demandId: string; id: string }> };
export async function DELETE(request: Request, context: Context) {
  try {
    const params = await context.params;
    return NextResponse.json(await correctRepairPartNeed(await getCurrentUser(), params.id, params.demandId, await request.json().catch(() => null), true));
  } catch (error) { return failure(error); }
}
export async function PATCH(request: Request, context: Context) {
  try {
    const params = await context.params;
    return NextResponse.json(await correctRepairPartNeed(await getCurrentUser(), params.id, params.demandId, await request.json().catch(() => null)));
  } catch (error) { return failure(error); }
}
