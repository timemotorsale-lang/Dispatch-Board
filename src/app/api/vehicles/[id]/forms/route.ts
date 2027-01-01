import { getCurrentUser } from "@/server/auth/current-user";
import { CaptureArchiveError } from "@/server/document-library/capture-archive";
import { InventoryFormsError, parseFormsAction } from "@/server/inventory-forms/domain";
import { changeInventoryFormsPack, fetchSavedInventoryForms, generateInventoryForms, readInventoryForms } from "@/server/inventory-forms/service";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" };

function failed(error: unknown) {
  if (error instanceof InventoryFormsError || error instanceof CaptureArchiveError) return Response.json({ error: error.message }, { status: error.status, headers });
  if (error instanceof SyntaxError) return Response.json({ error: "Review the form request." }, { status: 400, headers });
  console.error("Inventory forms request failed", error instanceof Error ? error.name : "Unknown");
  return Response.json({ error: "Forms & Documents is temporarily unavailable. Retry without losing the selection." }, { status: 503, headers });
}
export async function GET(request: Request, context: Context) {
  try {
    const actor = await getCurrentUser(), { id } = await context.params;
    const params = new URL(request.url).searchParams;
    const saved = params.get("saved");
    const inventoryUnitId = params.get("inventoryUnitId") ?? undefined;
    if (saved) {
      const { bytes, contentType } = await fetchSavedInventoryForms(actor, id, saved, inventoryUnitId);
      return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": contentType, "Content-Disposition": "inline" } });
    }
    return Response.json(await readInventoryForms(actor, id, inventoryUnitId), { headers });
  } catch (error) { return failed(error); }
}
export async function POST(request: Request, context: Context) {
  try {
    const origin = request.headers.get("origin");
    if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && new URL(origin).host !== (request.headers.get("host") || new URL(request.url).host))) throw new InventoryFormsError("Open this action from Dispatch Board.", 403);
    if (Number(request.headers.get("content-length") ?? 0) > 200_000) throw new InventoryFormsError("The form request is too large.", 413);
    const body = await request.text();
    if (new TextEncoder().encode(body).length > 200_000) throw new InventoryFormsError("The form request is too large.", 413);
    const actor = await getCurrentUser(), { id } = await context.params;
    if (!actor?.isActive) throw new InventoryFormsError("Sign in to use Forms & Documents.", 401);
    const inventoryUnitId = new URL(request.url).searchParams.get("inventoryUnitId") ?? undefined;
    const edit = parseFormsAction(JSON.parse(body));
    if ("forms" in edit) {
      const result = await generateInventoryForms(actor, id, edit, inventoryUnitId);
      if ("bytes" in result && result.bytes) return new Response(new Uint8Array(result.bytes), { headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="tms-inventory-forms.pdf"', "X-Inventory-Forms-Fingerprint": result.fingerprint! } });
      return Response.json(result, { headers });
    }
    return Response.json(await changeInventoryFormsPack(actor, id, edit, inventoryUnitId), { headers });
  } catch (error) { return failed(error); }
}


