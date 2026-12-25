import { getCurrentUser } from "@/server/auth/current-user";
import { collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { resolveMigrationException, synchronizeMigrationExceptions } from "@/server/migration/exception-center";

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const actor = await getCurrentUser();
    const input = await readJsonBody(request, 4096);
    return collectionsJson(input.action === "SYNC" ? await synchronizeMigrationExceptions(actor) : await resolveMigrationException(actor, input));
  } catch (error) {
    return collectionsErrorResponse(error);
  }
}
