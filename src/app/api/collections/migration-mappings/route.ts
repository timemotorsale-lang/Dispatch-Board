import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { saveMigrationMapping } from "@/server/migration/mapping-versions";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const actor = await getCurrentUser();
    const input = await readJsonBody(request, 16_000);
    return collectionsJson(await saveMigrationMapping(actor, input));
  } catch (error) {
    return collectionsErrorResponse(error);
  }
}
