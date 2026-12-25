import { getCurrentUser } from "@/server/auth/current-user";
import { CollectionsError } from "@/features/collections/config/permissions";
import { collectionsErrorResponse, collectionsJson, requireSameOrigin } from "@/features/collections/server/http";
import { DIRECTORY_MAX_BYTES } from "@/server/crm-next/customer-directory-import-parser";
import { DirectoryImportError, resolveCustomerDirectoryImportScope } from "@/server/crm-next/customer-directory-import";
import { restoreHistoricalDirectoryExceptions } from "@/server/migration/exception-center";
import { readBoundedMigrationForm } from "@/server/migration/bounded-multipart";

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const actor = await getCurrentUser();
    // Resolve location, organization and effective creation authority before consuming any bytes.
    await resolveCustomerDirectoryImportScope(actor);
    const form = await readBoundedMigrationForm(request, DIRECTORY_MAX_BYTES + 1024 * 1024);
    const file = form.get("file"), receiptId = form.get("receiptId");
    if (!(file instanceof File) || file.size > DIRECTORY_MAX_BYTES || !file.size || typeof receiptId !== "string" || !receiptId || receiptId.length > 100) throw new CollectionsError("Choose the original workbook and receipt.");
    return collectionsJson(await restoreHistoricalDirectoryExceptions(actor, { receiptId, fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }));
  } catch(error) { return collectionsErrorResponse(error instanceof DirectoryImportError ? new CollectionsError(error.message, error.status) : error); }
}
