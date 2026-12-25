import { getCurrentUser } from "@/server/auth/current-user";
import { saveContractCompletion } from "@/features/collections/server/contract-completion";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

export async function POST(request: Request) {
  try {
    assertModuleOn(); requireSameOrigin(request);
    return collectionsJson(await saveContractCompletion(await getCurrentUser(), await readJsonBody(request, 10000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
