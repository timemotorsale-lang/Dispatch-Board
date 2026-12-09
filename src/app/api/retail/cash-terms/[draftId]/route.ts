import { NextResponse } from "next/server";
import { getDealsUser } from "@/server/auth/workflow-user";
import { isTrustedAppMutation } from "@/lib/app-request-origin";
import { readRetailCashTerms, saveRetailCashTerms } from "@/server/retail-dms/shared-cash-terms";
import { SalesDocumentsError } from "@/server/sales-documents/domain";

type Context = { params: Promise<{ draftId: string }> };
function failure(error: unknown) {
  return NextResponse.json({ error: error instanceof SalesDocumentsError ? error.message : "Could not load or save this cash worksheet. Reopen the deal and retry." },
    { status: error instanceof SalesDocumentsError ? error.status : 503 });
}
export async function GET(_request: Request, context: Context) {
  try {
    const actor = await getDealsUser();
    const view = actor && await readRetailCashTerms(actor, (await context.params).draftId);
    return view ? NextResponse.json(view, { headers: { "Cache-Control": "private, no-store" } }) : NextResponse.json({ error: "This cash deal is unavailable." }, { status: 404 });
  } catch (error) { return failure(error); }
}
export async function PATCH(request: Request, context: Context) {
  if (!isTrustedAppMutation(request)) return NextResponse.json({ error: "Open the deal from this application before saving." }, { status: 403 });
  try {
    const actor = await getDealsUser();
    if (!actor) return NextResponse.json({ error: "Sign in to open this deal." }, { status: 401 });
    const body = await request.json().catch(() => null);
    return NextResponse.json(await saveRetailCashTerms(actor, (await context.params).draftId, body));
  } catch (error) { return failure(error); }
}
