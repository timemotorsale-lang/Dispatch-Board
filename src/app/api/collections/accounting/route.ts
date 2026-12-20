import { getCurrentUser } from "@/server/auth/current-user";
import { exportAccountingDraft, getAccountingDraft, saveAccountingMapping } from "@/features/collections/server/accounting-draft-service";
import { CollectionsError } from "@/features/collections/config/permissions";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    return collectionsJson(await getAccountingDraft(await getCurrentUser(), new URL(request.url).searchParams.get("date") ?? undefined));
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn(); requireSameOrigin(request);
    const user = await getCurrentUser(), input = await readJsonBody(request, 5000);
    if (input.action === "MAP") return collectionsJson(await saveAccountingMapping(user, input));
    if (input.action === "EXPORT") return new Response(await exportAccountingDraft(user, input), { headers: {"content-type":"text/csv; charset=utf-8", "cache-control":"no-store", "content-disposition":"attachment; filename=shadow-accounting-review.csv"} });
    throw new CollectionsError("Unknown accounting draft action.");
  } catch (error) { return collectionsErrorResponse(error); }
}
