import { getCurrentUser } from "@/server/auth/current-user";
import { InventoryFormsError } from "@/server/inventory-forms/domain";
import { generateBlankInventoryForms } from "@/server/inventory-forms/blank-service";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" };
const maximumBytes = 20_000;
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && new URL(origin).host !== (request.headers.get("host") || new URL(request.url).host))) throw new InventoryFormsError("Open this action from Dispatch Board.", 403);
    const actor = await getCurrentUser();
    if (!actor?.isActive) throw new InventoryFormsError("Sign in to use Forms & Documents.", 401);
    if (Number(request.headers.get("content-length") ?? 0) > maximumBytes) throw new InventoryFormsError("The form request is too large.", 413);
    const body = await request.text();
    if (new TextEncoder().encode(body).length > maximumBytes) throw new InventoryFormsError("The form request is too large.", 413);
    const bytes = await generateBlankInventoryForms(actor, JSON.parse(body));
    return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="tms-blank-inventory-forms.pdf"' } });
  } catch (error) {
    if (error instanceof InventoryFormsError) return Response.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError) return Response.json({ error: "Review the blank preview request." }, { status: 400, headers });
    console.error("Blank inventory form preview failed", error instanceof Error ? error.name : "Unknown");
    return Response.json({ error: "Blank document preview is temporarily unavailable. Retry without losing the selection." }, { status: 503, headers });
  }
}
