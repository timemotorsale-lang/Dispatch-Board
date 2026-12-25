import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { CollectionsError } from "@/features/collections/config/permissions";
import { getIntegrationOutbox, prepareIntegrationRequest, recordIntegrationReadiness, rehearsePaymentCallback, transitionIntegrationRequest } from "@/features/collections/server/integrations/outbox";

export async function GET() {
  try { assertModuleOn(); return collectionsJson(await getIntegrationOutbox(await getCurrentUser())); }
  catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn(); requireSameOrigin(request);
    const body = await readJsonBody(request, 10000), user = await getCurrentUser();
    if (body.action === "PREPARE") return collectionsJson(await prepareIntegrationRequest(user, body));
    if (body.action === "PAYMENT_CALLBACK") return collectionsJson(await rehearsePaymentCallback(user, body));
    if (body.action === "RECORD" || body.action === "WITHDRAW") return collectionsJson(await recordIntegrationReadiness(user, body));
    if (body.action === "REVIEW" || body.action === "RUN" || body.action === "VOID") return collectionsJson(await transitionIntegrationRequest(user, body));
    throw new CollectionsError("Unknown simulation action.");
  } catch (error) { return collectionsErrorResponse(error); }
}
