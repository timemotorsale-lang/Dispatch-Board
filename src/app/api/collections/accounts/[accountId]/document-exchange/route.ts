import { getCurrentUser } from "@/server/auth/current-user";
import { getDocumentExchange, updateDocumentExchange } from "@/features/collections/server/document-exchange";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

type Context = { params: Promise<{ accountId: string }> };

export async function GET(_request: Request, context: Context) {
  try {
    assertModuleOn();
    return collectionsJson(await getDocumentExchange(await getCurrentUser(), (await context.params).accountId));
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await updateDocumentExchange(await getCurrentUser(), (await context.params).accountId, await readJsonBody(request, 16_000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
