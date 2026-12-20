import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { getSettlementRegister, saveSettlementBatch } from "@/features/collections/server/settlement-service";

export async function GET(request: Request) {
  try {
    assertModuleOn(); const query = new URL(request.url).searchParams;
    return collectionsJson(await getSettlementRegister(await getCurrentUser(), query.get("from") ?? undefined, query.get("to") ?? undefined));
  } catch (error) { return collectionsErrorResponse(error); }
}
export async function POST(request: Request) {
  try { assertModuleOn(); requireSameOrigin(request); return collectionsJson(await saveSettlementBatch(await getCurrentUser(), await readJsonBody(request, 100_000))); }
  catch (error) { return collectionsErrorResponse(error); }
}
