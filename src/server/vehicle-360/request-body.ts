import { SALES_VIDEO_MAX_BYTES } from "./sales-media-domain";

// JSON base64 is deliberately bounded before decoding and before allocating
// a complete request buffer. Allow room for ordinary evidence metadata.
export const EVIDENCE_REQUEST_MAX_BYTES = Math.ceil(SALES_VIDEO_MAX_BYTES / 3) * 4 + 64 * 1024;
export class EvidenceRequestTooLarge extends Error {
  constructor() { super("Evidence upload request exceeds the supported size."); }
}

export async function readEvidenceRequestJson(request: Request, maxBytes = EVIDENCE_REQUEST_MAX_BYTES) {
  const declaredLength = Number(request.headers.get("content-length"));
  if (declaredLength > maxBytes) throw new EvidenceRequestTooLarge();
  if (!request.body) throw new Error("Evidence request body is required.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new EvidenceRequestTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Evidence request must be an object.");
  // Route handlers normalize and authorize the untrusted request in the service.
  return value as Record<string, unknown>;
}
