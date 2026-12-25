/**
 * Inbound media entries are provider metadata, not trusted document links.
 * Only expose verified private documents belonging to the visible account.
 */
export type InboxAttachment =
  | { index: number; state: "SAVED"; documentId: string; fileName: string }
  | { index: number; state: "PENDING" | "UNAVAILABLE" };

type SavedDocument = { id: string; ownerId: string; fileName: string };
const SUPPORTED = new Set(["application/pdf", "image/jpeg", "image/png"]);

function mediaEntries(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw.slice(0, 10) : [];
}

function mediaEntry(raw: unknown) {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
}

export function inboundAttachmentIds(raw: unknown): string[] {
  return mediaEntries(raw).flatMap(value => {
    const id = mediaEntry(value)?.savedDocumentId;
    return typeof id === "string" && id.length > 0 && id.length <= 200 ? [id] : [];
  });
}

export function inboundAttachmentCount(raw: unknown): number {
  return mediaEntries(raw).length;
}

/** The caller supplies documents already filtered to the actor's organization and visible account. */
export function inboxAttachments(raw: unknown, accountId: string | null, documents: ReadonlyMap<string, SavedDocument>): InboxAttachment[] {
  return mediaEntries(raw).map((value, index) => {
    const entry = mediaEntry(value);
    if (!entry) return { index, state: "UNAVAILABLE" };
    if (entry.savedDocumentId) {
      const doc = typeof entry.savedDocumentId === "string" ? documents.get(entry.savedDocumentId) : undefined;
      if (doc && accountId && doc.ownerId === accountId) return { index, state: "SAVED", documentId: doc.id, fileName: doc.fileName };
      // A stale or cross-account reference is not a pending download.
      return { index, state: "UNAVAILABLE" };
    }
    if (typeof entry.url !== "string" || !entry.url || (typeof entry.contentType === "string" && entry.contentType && !SUPPORTED.has(entry.contentType.split(";")[0].trim().toLowerCase()))) {
      return { index, state: "UNAVAILABLE" };
    }
    return { index, state: "PENDING" };
  });
}
