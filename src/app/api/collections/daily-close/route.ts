import { saveReceiptClose } from "@/features/collections/server/receipt-close-service";
import { getCurrentUser } from "@/server/auth/current-user";
import { getDailyClose, getDailyCloseDraftCsv, saveDailyCloseReview, saveTenderEvidence, saveShadowSeal } from "@/features/collections/server/daily-close-service";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    const user = await getCurrentUser();
    const params = new URL(request.url).searchParams;
    const date = params.get("date") ?? undefined;
    if (params.get("format") === "csv") {
      const csv = await getDailyCloseDraftCsv(user, date);
      return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store", "content-disposition": 'attachment; filename="shadow-accounting-inventory.csv"' } });
    }
    return collectionsJson(await getDailyClose(user, date));
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const input = await readJsonBody(request, 10000);
    const user = await getCurrentUser();
    if (input.action === "SAVE_RECEIPT_CLOSE") return collectionsJson(await saveReceiptClose(user, input));
    if (input.action === "SAVE_TENDER" || input.action === "VOID_TENDER") return collectionsJson(await saveTenderEvidence(user, input));
    if (input.action === "SEAL_SHADOW_DAY" || input.action === "REOPEN_SHADOW_DAY") return collectionsJson(await saveShadowSeal(user, input));
    return collectionsJson(await saveDailyCloseReview(user, input));
  } catch (error) { return collectionsErrorResponse(error); }
}
