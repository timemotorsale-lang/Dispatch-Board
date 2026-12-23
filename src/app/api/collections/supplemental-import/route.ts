import { getCurrentUser } from "@/server/auth/current-user";
import { CollectionsError } from "@/features/collections/config/permissions";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, requireSameOrigin, readJsonBody } from "@/features/collections/server/http";
import { approveSupplementalMatches, finishSupplementalImport, getSupplementalImport, getSupplementalSourceRow, listSupplementalImports, previewSupplementalImport } from "@/features/collections/server/supplemental-import-service";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    const actor = await getCurrentUser();
    const query = new URL(request.url).searchParams;
    const id = query.get("id");
    if (id && query.has("row")) return collectionsJson(await getSupplementalSourceRow(actor, id, Number(query.get("row"))));
    return collectionsJson(id ? await getSupplementalImport(actor, id, query.get("filter") ?? "ALL", Number(query.get("page") ?? 1)) : await listSupplementalImports(actor));
  } catch (error) { return collectionsErrorResponse(error); }
}
export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const actor = await getCurrentUser();
    if (request.headers.get("content-type")?.includes("application/json")) {
      const body = await readJsonBody(request);
      if (typeof body.id === "string" && body.action === "approveMatches") return collectionsJson(await approveSupplementalMatches(actor, body.id, body));
      if (typeof body.id !== "string" || (body.action !== "commit" && body.action !== "cancel")) throw new CollectionsError("Invalid import action.");
      return collectionsJson(await finishSupplementalImport(actor, body.id, body.action));
    }
    if (Number(request.headers.get("content-length")) > 11 * 1024 * 1024) throw new CollectionsError("The file is larger than 10 MB.", 413);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new CollectionsError("Choose the supplementary report.");
    return collectionsJson(await previewSupplementalImport(actor, { fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()), asOfDate: typeof form.get("asOfDate") === "string" ? String(form.get("asOfDate")) || null : null }));
  } catch (error) { return collectionsErrorResponse(error); }
}
