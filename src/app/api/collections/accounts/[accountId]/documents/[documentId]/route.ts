import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";

import { getCurrentUser } from "@/server/auth/current-user";
import { prisma } from "@/server/db/client";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { CollectionsError } from "@/features/collections/config/permissions";
import { collectionsAccess } from "@/features/collections/server/access";
import { findAccount } from "@/features/collections/server/account-service";
import { assertModuleOn, collectionsErrorResponse } from "@/features/collections/server/http";

const VIEWABLE = new Set(["application/pdf", "image/png", "image/jpeg"]);
const CHECKSUM_REQUIRED = new Set(["COLLECTIONS_INTERNAL_FORM_PACKET", "COLLECTIONS_INTERNAL_FINANCIAL_DOCUMENT", "COLLECTIONS_INTERNAL_MERGED_TEMPLATE"]);

/** Opens a private Collections document (insurance proof, letter, bankruptcy paper) for staff who can see the account. */
export async function GET(_request: Request, context: { params: Promise<{ accountId: string; documentId: string }> }) {
  try {
    assertModuleOn();
    const access = await collectionsAccess(await getCurrentUser(), "VIEW");
    const { accountId, documentId } = await context.params;
    await findAccount(prisma, access, accountId);
    const document = await prisma.documentLibraryDocument.findFirst({ where: { id: documentId, organizationId: access.organizationId, ownerType: "COLLECTION_ACCOUNT", ownerId: accountId, sensitivity: "RESTRICTED", archivedAt: null, status: { not: "ARCHIVED" } } });
    if (!document) throw new CollectionsError("This document isn't on the account.", 404);
    const runtime = resolveDocumentStorageRuntimeFromEnv();
    const key = document.storageReference.startsWith("local-private://") ? document.storageReference.slice("local-private://".length) : "";
    if (!runtime.localPrivateRoot || !key) throw new CollectionsError("This file is stored where the app can't preview it. Open it from the Document Library.", 409);
    const root = await realpath(runtime.localPrivateRoot);
    const path = await realpath(resolve(root, key));
    const withinRoot = relative(root, path);
    if (!withinRoot || isAbsolute(withinRoot) || withinRoot === ".." || withinRoot.startsWith(".." + sep)) throw new CollectionsError("This document can't be opened.", 404);
    const bytes = await readFile(path);
    const strictRetention = CHECKSUM_REQUIRED.has(document.documentType);
    if ((strictRetention && (!document.checksumSha256 || document.sizeBytes == null)) ||
      (document.sizeBytes != null && document.sizeBytes !== bytes.length) ||
      (document.checksumSha256 && createHash("sha256").update(bytes).digest("hex") !== document.checksumSha256)) {
      throw new CollectionsError("The saved document did not pass its integrity check. Ask an administrator to review it before opening.", 409);
    }
    const type = VIEWABLE.has(document.contentType ?? "") ? document.contentType! : "application/octet-stream";
    const name = document.fileName.replace(/["\r\n]/g, "_");
    return new Response(new Uint8Array(bytes), { headers: {
      "cache-control": "private, no-store", "content-type": type, "x-content-type-options": "nosniff",
      "content-disposition": `${type === "application/octet-stream" ? "attachment" : "inline"}; filename="${name}"`, "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
    } });
  } catch (error) { return collectionsErrorResponse(error); }
}
