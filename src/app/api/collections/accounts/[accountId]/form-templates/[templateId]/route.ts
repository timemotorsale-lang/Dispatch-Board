import { getCurrentUser } from "@/server/auth/current-user";
import { CollectionsError } from "@/features/collections/config/permissions";
import { generateAccountTemplateMerge, previewAccountTemplateMerge } from "@/features/collections/server/account-form-templates";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

type Context = { params: Promise<{ accountId: string; templateId: string }> };

export async function POST(request: Request, context: Context) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const { accountId, templateId } = await context.params;
    const input = await readJsonBody(request, 4000);
    const actor = await getCurrentUser();
    if (input.action === "preview") return collectionsJson(await previewAccountTemplateMerge(actor, accountId, templateId));
    if (input.action === "generate") return collectionsJson(await generateAccountTemplateMerge(actor, accountId, templateId, input));
    throw new CollectionsError("Choose preview or generate for the selected template.");
  } catch (error) { return collectionsErrorResponse(error); }
}
