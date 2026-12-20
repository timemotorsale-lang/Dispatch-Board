import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { saveDisputeCase } from "@/features/collections/server/credit-disputes";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await saveDisputeCase(await getCurrentUser(), await readJsonBody(request, 10000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
