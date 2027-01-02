import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { MarketingConflict, MarketingUnavailable, parseMarketingEdit } from "@/server/inventory-marketing/domain";
import { readInventoryMarketing, writeInventoryMarketing } from "@/server/inventory-marketing/service";

const headers = { "Cache-Control": "no-store" };
type Context = { params: Promise<{ id: string }> };

function responseError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (error instanceof MarketingConflict) return NextResponse.json({ error: message }, { status: 409, headers });
  if (error instanceof MarketingUnavailable) return NextResponse.json({ error: message }, { status: 404, headers });
  if (message === "Authentication required.") return NextResponse.json({ error: message }, { status: 401, headers });
  if (message.startsWith("Retail inventory workflow is paused")) return NextResponse.json({ error: message }, { status: 403, headers });
  if (message.startsWith("Vehicle capability required")) return NextResponse.json({ error: "Access to this inventory marketing record is restricted." }, { status: 403, headers });
  return NextResponse.json({ error: "Marketing is temporarily unavailable." }, { status: 500, headers });
}

export async function GET(_request: Request, context: Context) {
  try {
    const actor = await getCurrentUser();
    const { id } = await context.params;
    return NextResponse.json(await readInventoryMarketing(actor, id), { headers });
  } catch (error) { return responseError(error); }
}

export async function POST(request: Request, context: Context) {
  const origin = request.headers.get("origin");
  try {
    if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && new URL(origin).host !== (request.headers.get("host") || new URL(request.url).host))) {
      return NextResponse.json({ error: "Open this action from Dispatch Board." }, { status: 403, headers });
    }
  } catch {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403, headers });
  }
  if (Number(request.headers.get("content-length") ?? 0) > 24_000) return NextResponse.json({ error: "Marketing request is too large." }, { status: 413, headers });
  const body = await request.text();
  if (new TextEncoder().encode(body).length > 24_000) return NextResponse.json({ error: "Marketing request is too large." }, { status: 413, headers });
  let edit;
  try { edit = parseMarketingEdit(JSON.parse(body)); }
  catch (error) {
    return NextResponse.json({ error: error instanceof SyntaxError ? "Invalid marketing request." : error instanceof Error ? error.message : "Invalid marketing request." }, { status: 400, headers });
  }
  try {
    const actor = await getCurrentUser();
    const { id } = await context.params;
    return NextResponse.json(await writeInventoryMarketing(actor, id, edit), { headers });
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith("Publication requires") || error.message.startsWith("This inventory cycle is closed"))) return NextResponse.json({ error: error.message }, { status: 409, headers });
    return responseError(error);
  }
}
