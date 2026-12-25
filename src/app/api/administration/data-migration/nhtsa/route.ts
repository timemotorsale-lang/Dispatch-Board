import { getCurrentUser } from "@/server/auth/current-user";
import { isGeneralManager } from "@/server/policies/access";
import { requireSameOrigin, readJsonBody } from "@/features/collections/server/http";
import { CollectionsError } from "@/features/collections/config/permissions";
import { getNhtsaSyncOverview, queueNhtsaSync, setNhtsaSyncSchedule, NhtsaSyncError } from "@/server/vehicle-identification/nhtsa-sync-operations";

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}
function failure(error: unknown) {
  if (error instanceof CollectionsError || error instanceof NhtsaSyncError) return json({ error: error.message }, error.status);
  return json({ error: "Synchronization service unavailable. Refresh and review the current state before retrying." }, 503);
}
async function manager() {
  const actor = await getCurrentUser();
  if (!actor) throw new CollectionsError("Sign in first.", 401);
  if (!isGeneralManager(actor)) throw new CollectionsError("General Manager access is required.", 403);
  return actor;
}

export async function GET() {
  try {
    await manager();
    return json(await getNhtsaSyncOverview());
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const actor = await manager();
    const value = await readJsonBody(request, 2048);
    if (value.action === "SYNC" && (value.kind === "all" || value.kind === "communications" || value.kind === "investigations")) {
      return json(await queueNhtsaSync({ kind: value.kind, actorId: actor.id }), 202);
    }
    if (value.action === "SCHEDULE" && typeof value.enabled === "boolean") {
      return json(await setNhtsaSyncSchedule({ enabled: value.enabled, actorId: actor.id }));
    }
    return json({ error: "Choose a supported synchronization action." }, 400);
  } catch (error) { return failure(error); }
}
