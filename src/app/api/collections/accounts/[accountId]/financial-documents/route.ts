import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { generateFinancialDocument } from "@/features/collections/server/financial-documents";

/** Only authenticated staff can generate an internal review PDF. No GET side effects. */
export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const input = await readJsonBody(request, 4000);
    const { accountId } = await context.params;
    const result = await generateFinancialDocument(await getCurrentUser(), accountId, input);
    return new Response(new Uint8Array(result.bytes).buffer, { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${result.fileName}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "x-collections-document-id": result.documentId, "x-collections-document-reused": result.reused ? "true" : "false" } });
  } catch (error) { return collectionsErrorResponse(error); }
}
