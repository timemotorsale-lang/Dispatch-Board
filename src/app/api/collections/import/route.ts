import { getCurrentUser } from "@/server/auth/current-user";
import { assertCollectionsPermission, CollectionsError } from "@/features/collections/config/permissions";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, requireSameOrigin } from "@/features/collections/server/http";
import { listCollectionsImports, previewCollectionsImport } from "@/features/collections/server/import-service";

import { MAX_IMPORT_BYTES, normalizeHeader, readTable } from "@/features/collections/import/parse";
import { isSupplementalReport, SUPPLEMENTAL_DETECTION_PROFILE } from "@/features/collections/import/supplemental";
import { previewSupplementalImport } from "@/features/collections/server/supplemental-import-service";

export async function GET() {
  try {
    assertModuleOn();
    return collectionsJson({ imports: await listCollectionsImports(await getCurrentUser()) });
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    if (Number(request.headers.get("content-length")) > 11 * 1024 * 1024) throw new CollectionsError("The file is larger than 10 MB.", 413);
    const actor = await getCurrentUser();
    assertCollectionsPermission(actor, "IMPORT");
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new CollectionsError("Choose the source file to upload.");
    const asOfDate = typeof form.get("asOfDate") === "string" ? String(form.get("asOfDate")) : null;
    if (!file.size || file.size > MAX_IMPORT_BYTES) throw new CollectionsError("Choose a nonempty CSV or Excel report up to 10 MB.", file.size > MAX_IMPORT_BYTES ? 413 : 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const input = { fileName: file.name, bytes, asOfDate: asOfDate || null };
    // Inspect the report's columns, not its filename. A supplementary upload never
    // enters the financial snapshot workflow, even when its title says Active Accounts.
    let supplementary = false;
    try {
      const table = await readTable(bytes, file.name, SUPPLEMENTAL_DETECTION_PROFILE);
      if (table.headers.some(h => normalizeHeader(h) === "all customers")) {
        // CRM directories must never enter the financial import history or alter account balances.
        return collectionsJson({ kind: "CRM_CUSTOMERS", destination: "/crm-next/customers/import" });
      }
      supplementary = isSupplementalReport(table);
    } catch {
      // Preserve the financial parser's existing unreadable-file rejection.
    }
    if (supplementary) {
      const result = await previewSupplementalImport(actor, input);
      return collectionsJson({ kind: "SUPPLEMENTARY", ...result });
    }
    return collectionsJson({ kind: "FINANCIAL", ...await previewCollectionsImport(actor, input) });
  } catch (error) { return collectionsErrorResponse(error); }
}
