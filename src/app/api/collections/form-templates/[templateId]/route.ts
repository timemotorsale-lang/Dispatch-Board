import { getCurrentUser } from "@/server/auth/current-user";
import { approveAccountFormTemplate, getAccountFormTemplatePdf } from "@/features/collections/server/account-form-templates";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

type Context = { params: Promise<{ templateId: string }> };

export async function GET(request: Request, context: Context) {
  try {
    assertModuleOn();
    const { templateId } = await context.params;
    const result = await getAccountFormTemplatePdf(await getCurrentUser(), templateId);
    const attachment = new URL(request.url).searchParams.get("download") === "1";
    return new Response(result.bytes.buffer as ArrayBuffer, { headers: {
      "cache-control": "private, no-store", "content-type": "application/pdf", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox", "referrer-policy": "no-referrer",
      "content-disposition": `${attachment ? "attachment" : "inline"}; filename="${result.fileName}"`
    } });
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function PATCH(request: Request, context: Context) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const { templateId } = await context.params;
    return collectionsJson(await approveAccountFormTemplate(await getCurrentUser(), templateId, await readJsonBody(request, 4000)));
  } catch (error) { return collectionsErrorResponse(error); }
}
