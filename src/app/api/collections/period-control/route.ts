import { getCurrentUser } from "@/server/auth/current-user";
import { getPeriodControl, savePeriodControl } from "@/features/collections/server/period-control";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

export async function GET() {
  try {
    assertModuleOn();
    return collectionsJson(await getPeriodControl(await getCurrentUser()));
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await savePeriodControl(await getCurrentUser(), await readJsonBody(request, 10000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
