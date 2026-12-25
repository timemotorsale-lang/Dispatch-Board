import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse } from "@/features/collections/server/http";
import { openStandaloneDocument } from "@/features/collections/server/standalone-documents";

export async function GET(_request: Request, context: { params: Promise<{ openingId: string; documentId: string }> }) {
  try {
    assertModuleOn();
    const { openingId, documentId } = await context.params;
    const result = await openStandaloneDocument(await getCurrentUser(), openingId, documentId);
    return new Response(new Uint8Array(result.bytes).buffer, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${result.fileName}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" } });
  } catch (error) { return collectionsErrorResponse(error); }
}
