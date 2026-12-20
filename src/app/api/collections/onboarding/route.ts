import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { saveRetailOnboarding } from "@/features/collections/server/retail-onboarding";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await saveRetailOnboarding(await getCurrentUser(), await readJsonBody(request, 10000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
