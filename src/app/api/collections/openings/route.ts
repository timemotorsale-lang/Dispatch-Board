import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { contractOpeningAction } from "@/features/collections/server/contract-opening";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await contractOpeningAction(await getCurrentUser(), await readJsonBody(request, 16000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
