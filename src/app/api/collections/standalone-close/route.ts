import { getCurrentUser } from "@/server/auth/current-user";
import { getStandaloneClose, getStandaloneCloseCsv, saveStandaloneClose } from "@/features/collections/server/standalone-close-service";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
export async function GET(request: Request) {
  try {
    assertModuleOn(); const actor = await getCurrentUser(), params = new URL(request.url).searchParams, date = params.get("date") ?? undefined;
    if (params.get("format") === "csv") return new Response(await getStandaloneCloseCsv(actor, date), { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store", "content-disposition": 'attachment; filename="standalone-shadow-inventory.csv"' } });
    return collectionsJson(await getStandaloneClose(actor, date));
  } catch (error) { return collectionsErrorResponse(error); }
}
export async function POST(request: Request) {
  try { assertModuleOn(); requireSameOrigin(request); return collectionsJson(await saveStandaloneClose(await getCurrentUser(), await readJsonBody(request, 100_000))); }
  catch (error) { return collectionsErrorResponse(error); }
}
