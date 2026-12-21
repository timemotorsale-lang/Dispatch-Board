import { getCurrentUser } from "@/server/auth/current-user";
import { assertCollectionsPermission, CollectionsError } from "@/features/collections/config/permissions";
import { getAccountFormTemplates, uploadAccountFormTemplate } from "@/features/collections/server/account-form-templates";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, requireSameOrigin } from "@/features/collections/server/http";

export async function GET() {
  try {
    assertModuleOn();
    return collectionsJson(await getAccountFormTemplates(await getCurrentUser()));
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    if (Number(request.headers.get("content-length")) > 11 * 1024 * 1024) throw new CollectionsError("Choose a blank PDF form up to 10 MB.", 413);
    // Actor resolution before accepting a potentially large upload; the domain service
    // independently enforces EDIT_SETTINGS and the actor's organization.
    const actor = assertCollectionsPermission(await getCurrentUser(), "EDIT_SETTINGS");
    return collectionsJson(await uploadAccountFormTemplate(actor, await request.formData()), 201);
  } catch (error) { return collectionsErrorResponse(error); }
}
