import { getCurrentUser } from "@/server/auth/current-user";
import { parseQueueContext } from "@/features/collections/domain/queue-navigation";
import { getQueue } from "@/features/collections/server/account-service";
import { assertModuleOn, collectionsErrorResponse, collectionsJson } from "@/features/collections/server/http";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    const params = new URL(request.url).searchParams;
    return collectionsJson(await getQueue(await getCurrentUser(), parseQueueContext(key => params.get(key))));
  } catch (error) { return collectionsErrorResponse(error); }
}
