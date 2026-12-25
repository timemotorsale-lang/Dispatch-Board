import { getCurrentUser } from "@/server/auth/current-user";
import { listAccountActivity } from "@/features/collections/server/account-activity";
import { assertModuleOn, collectionsErrorResponse, collectionsJson } from "@/features/collections/server/http";

export async function GET(request: Request, context: { params: Promise<{ accountId: string }> }) {
  try {
    assertModuleOn();
    return collectionsJson(await listAccountActivity(await getCurrentUser(), (await context.params).accountId, new URL(request.url).searchParams));
  } catch (error) { return collectionsErrorResponse(error); }
}
