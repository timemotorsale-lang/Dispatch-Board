import { CollectionsError } from "@/features/collections/config/permissions";

/** Size-limit the bytes actually consumed, including chunked requests without a content-length. */
export async function readBoundedMigrationForm(request: Request, maxBytes: number): Promise<FormData> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new CollectionsError("The upload exceeds the allowed size.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new CollectionsError("Choose a source file.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new CollectionsError("The upload exceeds the allowed size.", 413);
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return await new Request(request.url, { method: "POST", headers: { "content-type": request.headers.get("content-type") ?? "" }, body: bytes }).formData();
  } catch { throw new CollectionsError("Malformed file upload."); }
}
