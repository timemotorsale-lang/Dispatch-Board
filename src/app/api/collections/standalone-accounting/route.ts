import { getCurrentUser } from "@/server/auth/current-user";
import { exportStandaloneAccountingDraft, getStandaloneAccountingDraft, saveStandaloneAccountingMapping } from "@/features/collections/server/standalone-accounting-service";
import { CollectionsError } from "@/features/collections/config/permissions";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    return collectionsJson(await getStandaloneAccountingDraft(await getCurrentUser(), new URL(request.url).searchParams.get("date") ?? undefined));
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn(); requireSameOrigin(request);
    const user = await getCurrentUser(), input = await readJsonBody(request, 5000);
    if (input.action === "MAP") return collectionsJson(await saveStandaloneAccountingMapping(user, input));
    if (input.action === "EXPORT") return new Response(await exportStandaloneAccountingDraft(user, input), { headers: {"content-type":"text/csv; charset=utf-8", "cache-control":"no-store", "content-disposition":"attachment; filename=standalone-shadow-accounting-review.csv"} });
    throw new CollectionsError("Unknown standalone accounting draft action.");
  } catch (error) { return collectionsErrorResponse(error); }
}
