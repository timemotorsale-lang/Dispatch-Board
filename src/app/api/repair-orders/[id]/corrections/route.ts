import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { getRepairOrderCorrections, correctRepairOrder } from "@/server/repair-order/correction-service";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";

const headers = { "Cache-Control": "no-store" };
function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "Repair-order correction failed.";
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  const conflict = error instanceof EnterpriseCommandConflictError || ["P2002", "P2025", "P2034"].includes(code);
  const unexpected = error instanceof Error && error.name.startsWith("Prisma") && !conflict;
  const status = message === "Authentication required." ? 401 : message.startsWith("Vehicle capability required:") ? 403 : message === "Repair order was not found." ? 404 : conflict ? 409 : unexpected ? 503 : 400;
  return NextResponse.json({ error: unexpected ? "Correction could not be confirmed. Reload the order before retrying." : conflict && !(error instanceof EnterpriseCommandConflictError) ? "The record changed or conflicts with another record. Reload and review before saving." : message }, { status, headers });
}
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try { return NextResponse.json(await getRepairOrderCorrections(await getCurrentUser(), (await params).id), { headers }); }
  catch (error) { return failure(error); }
}
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try { return NextResponse.json(await correctRepairOrder(await getCurrentUser(), (await params).id, await request.json().catch(() => null)), { headers }); }
  catch (error) { return failure(error); }
}
