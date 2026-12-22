import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { verifyServicingActivation } from "@/features/collections/server/servicing-activation";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const body = await readJsonBody(request, 32_000);
    return collectionsJson(await verifyServicingActivation(await getCurrentUser(), body.accounts));
  } catch (error) { return collectionsErrorResponse(error); }
}
