import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { saveCutoverEvidence } from "@/features/collections/server/cutover-readiness";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const input = await readJsonBody(request, 12000);
    return collectionsJson(await saveCutoverEvidence(await getCurrentUser(), input));
  } catch (error) { return collectionsErrorResponse(error); }
}
