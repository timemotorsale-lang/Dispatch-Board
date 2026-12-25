import { getCurrentUser } from "@/server/auth/current-user";
import { CollectionsError } from "@/features/collections/config/permissions";
import { generateAccountForms, previewAccountForms } from "@/features/collections/server/account-forms";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const input = await readJsonBody(request, 4000);
    const { accountId } = await context.params;
    const actor = await getCurrentUser();
    if (input.action === "preview") return collectionsJson(await previewAccountForms(actor, accountId, input));
    if (input.action === "generate") return collectionsJson(await generateAccountForms(actor, accountId, input));
    throw new CollectionsError("Choose preview or generate for the selected forms.");
  } catch (error) { return collectionsErrorResponse(error); }
}
