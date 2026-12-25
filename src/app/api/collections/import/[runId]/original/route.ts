import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep } from "node:path";

import { getCurrentUser } from "@/server/auth/current-user";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { CollectionsError } from "@/features/collections/config/permissions";
import { MAX_IMPORT_BYTES } from "@/features/collections/import/parse";
import { collectionsAccess } from "@/features/collections/server/access";
import { assertModuleOn, collectionsErrorResponse } from "@/features/collections/server/http";

/** Original financial reports are available only to managers authorized to import
 * for the same organization. Never expose a public storage reference. */
export async function GET(_request: Request, context: { params: Promise<{ runId: string }> }) {
  try {
    assertModuleOn();
    const access = await collectionsAccess(await getCurrentUser(), "IMPORT");
    const { runId } = await context.params;
    const run = await prisma.collectionsImportRun.findFirst({ where: { id: runId, organizationId: access.organizationId, profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS" }, select: { fileDocumentId: true, fileHash: true } });
    if (!run?.fileDocumentId) throw new CollectionsError("No original was saved for this import.", 404);
    const doc = await prisma.documentLibraryDocument.findFirst({
      where: { id: run.fileDocumentId, organizationId: access.organizationId, ownerType: "COLLECTIONS_IMPORT", ownerId: runId, documentType: "COLLECTIONS_IMPORT_FILE", sensitivity: "RESTRICTED", archivedAt: null, status: { not: "ARCHIVED" } },
      select: { storageReference: true, checksumSha256: true, fileName: true }
    });
    if (!doc) throw new CollectionsError("The original file is not available.", 404);

    const runtime = resolveDocumentStorageRuntimeFromEnv();
    const prefix = "local-private://";
    if (!runtime.localPrivateRoot || !doc.storageReference.startsWith(prefix)) throw new CollectionsError("The original is unavailable in this server's private document storage.", 409);
    const unreadable = () => new CollectionsError("The saved original file cannot be read. Ask the system administrator to check private document storage.", 409);
    const root = await realpath(runtime.localPrivateRoot).catch(() => { throw unreadable(); });
    const path = await realpath(resolve(root, doc.storageReference.slice(prefix.length))).catch(() => { throw unreadable(); });
    const withinRoot = relative(root, path);
    if (!withinRoot || isAbsolute(withinRoot) || withinRoot === ".." || withinRoot.startsWith(".." + sep)) throw new CollectionsError("The original file is not available.", 404);
    const info = await stat(path).catch(() => { throw unreadable(); });
    if (!info.isFile() || info.size < 1 || info.size > MAX_IMPORT_BYTES) throw new CollectionsError("The original file cannot be verified.", 409);
    const bytes = await readFile(path).catch(() => { throw unreadable(); });
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== run.fileHash || checksum !== doc.checksumSha256) throw new CollectionsError("The original file failed its integrity check. Contact the system administrator.", 409);
    const name = doc.fileName.replace(/[^a-zA-Z0-9._ -]/g, "_") || "source-report";
    return new Response(new Uint8Array(bytes), { headers: {
      "cache-control": "private, no-store", "content-type": "application/octet-stream",
      "x-content-type-options": "nosniff", "content-disposition": `attachment; filename="${name}"`,
      "content-security-policy": "default-src 'none'; sandbox"
    } });
  } catch (error) { return collectionsErrorResponse(error); }
}
