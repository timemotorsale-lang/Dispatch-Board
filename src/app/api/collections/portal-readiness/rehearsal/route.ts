import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { saveCustomerPortalRehearsal } from "@/features/collections/server/customer-portal-rehearsal";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await saveCustomerPortalRehearsal(await getCurrentUser(), await readJsonBody(request, 1000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
