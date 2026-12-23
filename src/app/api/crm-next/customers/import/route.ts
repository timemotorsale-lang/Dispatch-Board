import { getCurrentUser } from "@/server/auth/current-user";
import { cookies } from "next/headers";
import { SESSION_COOKIE_NAME } from "@/server/auth/session";
import { DirectoryImportError, canImportCustomerDirectory, importCustomerDirectory } from "@/server/crm-next/customer-directory-import";
import { DIRECTORY_MAX_BYTES } from "@/server/crm-next/customer-directory-import-parser";
import { requireSameOrigin } from "@/features/collections/server/http";
import { CollectionsError } from "@/features/collections/config/permissions";

const headers = { "cache-control": "no-store" };
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const actor = await getCurrentUser();
    if (!actor) throw new DirectoryImportError("Sign in to Customer Records.", 401);
    if (!canImportCustomerDirectory(actor)) throw new DirectoryImportError("A manager in the active CRM workspace is required.", 403);
    if (Number(request.headers.get("content-length")) > DIRECTORY_MAX_BYTES + 1024 * 1024) throw new DirectoryImportError("Upload a file up to 10 MB.", 413);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size > DIRECTORY_MAX_BYTES || !file.size) throw new DirectoryImportError("Choose a nonempty customer directory CSV or Excel file, up to 10 MB.");
    const token = form.get("confirmToken");
    if (token !== null && (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))) throw new DirectoryImportError("Preview the file before confirming.");
    const sessionKey = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    if (!sessionKey) throw new DirectoryImportError("Sign in again to import customers.", 401);
    const result = await importCustomerDirectory(actor, { fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()), sessionKey, confirmToken: token ?? undefined });
    return Response.json(result, { headers });
  } catch (e) {
    if (e instanceof DirectoryImportError || e instanceof CollectionsError) return Response.json({ error: e.message }, { status: e.status, headers });
    return Response.json({ error: "Customer import could not finish. No partial batch was saved. Preview again to check whether the original import was already saved." }, { status: 503, headers });
  }
}
