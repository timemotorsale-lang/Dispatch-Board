import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, requireSameOrigin } from "@/features/collections/server/http";
import { getIntegrationsHealth } from "@/features/collections/server/integrations/registry";
import { collectionsAccess } from "@/features/collections/server/access";
import { CollectionsError } from "@/features/collections/config/permissions";

export async function GET() {
  try {
    assertModuleOn();
    return collectionsJson(await getIntegrationsHealth(await getCurrentUser()));
  } catch (error) { return collectionsErrorResponse(error); }
}

/** Older clients must use the reviewed test outbox; no unreviewed UI dispatch. */
export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    await collectionsAccess(await getCurrentUser(), "EDIT_SETTINGS");
    throw new CollectionsError("Open Integrations → Readiness & test outbox to prepare and review the synthetic request.", 409);
  } catch (error) { return collectionsErrorResponse(error); }
}
