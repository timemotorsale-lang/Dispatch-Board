import { getCurrentUser } from "@/server/auth/current-user";
import { CollectionsError } from "@/features/collections/config/permissions";
import { MAX_IMPORT_BYTES } from "@/features/collections/import/parse";
import { collectionsAccess } from "@/features/collections/server/access";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, requireSameOrigin } from "@/features/collections/server/http";
import { previewMigrationReview, recordMigrationReview, withdrawMigrationReview } from "@/features/collections/server/migration-readiness";

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const actor = await getCurrentUser();
    await collectionsAccess(actor, "APPROVE_MONEY");
    if (Number(request.headers.get("content-length")) > MAX_IMPORT_BYTES + 200_000) throw new CollectionsError("The source file is larger than 10 MB.", 413);
    const form = await request.formData();
    const action = form.get("action");
    const previousId = form.get("previousId") || null;
    if (action === "WITHDRAW") return collectionsJson(await withdrawMigrationReview(actor, { kind: form.get("kind"), previousId, reason: form.get("reason") }));
    if (action !== "PREVIEW" && action !== "RECORD") throw new CollectionsError("Choose preview or record.");
    const file = form.get("file");
    if (!(file instanceof File) || !file.size) throw new CollectionsError("Choose a source file.");
    if (file.size > MAX_IMPORT_BYTES) throw new CollectionsError("The source file is larger than 10 MB.", 413);
    let columnMap: unknown;
    try { columnMap = JSON.parse(String(form.get("columnMap") ?? "{}") || "{}"); } catch { throw new CollectionsError("The column map is not valid JSON."); }
    const input = { kind: form.get("kind"), through: form.get("through"), sourceLocator: form.get("sourceLocator"), declaredRows: form.get("declaredRows"), fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()), columnMap, mappingVersionId: form.get("mappingVersionId") };
    if (action === "PREVIEW") return collectionsJson(await previewMigrationReview(actor, input));
    return collectionsJson(await recordMigrationReview(actor, { ...input, previousId, token: form.get("token"), confirmed: form.get("confirmed") === "yes" }));
  } catch (error) { return collectionsErrorResponse(error); }
}
