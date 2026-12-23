import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsJson, collectionsErrorResponse } from "@/features/collections/server/http";
import { getAccountPerformance } from "@/features/collections/server/performance-service";

export async function GET(request: Request, { params }: { params: Promise<{ accountId: string }> }) {
  try {
    assertModuleOn();
    return collectionsJson(await getAccountPerformance(await getCurrentUser(), (await params).accountId, Object.fromEntries(new URL(request.url).searchParams)));
  } catch (error) { return collectionsErrorResponse(error); }
}
