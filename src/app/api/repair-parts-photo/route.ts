import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { authorizePhotoAnalysis } from "@/server/repair-parts-photo/access";
import { PHOTO_REQUEST_MAX_BYTES, PhotoPartsError, readPhotoRequest } from "@/server/repair-parts-photo/domain";
import { analyzePartsPhotos, photoProviderEnabled } from "@/server/repair-parts-photo/provider";

const headers = { "Cache-Control": "no-store" };
async function verifyAccess(request: Request) {
  await authorizePhotoAnalysis(await getCurrentUser(), new URL(request.url).searchParams.get("repairOrderId") ?? "");
}
function failure(error: unknown) {
  return NextResponse.json({ error: error instanceof PhotoPartsError ? error.message : "Photo analysis is unavailable. Add inspected parts manually." }, { status: error instanceof PhotoPartsError ? error.status : 500, headers });
}

export async function GET(request: Request) {
  try {
    await verifyAccess(request);
    return NextResponse.json({ enabled: photoProviderEnabled() }, { headers });
  } catch (error) { return failure(error); }
}

// A bounded streamed read also covers requests without a Content-Length header.
async function readBoundedJson(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new PhotoPartsError("Unsupported photo request.", 415);
  if (Number(request.headers.get("content-length")) > PHOTO_REQUEST_MAX_BYTES) throw new PhotoPartsError("Selected photos are too large.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new PhotoPartsError("Select photos to analyze.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PHOTO_REQUEST_MAX_BYTES) { await reader.cancel(); throw new PhotoPartsError("Selected photos are too large.", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new PhotoPartsError("Invalid photo request."); }
}

export async function POST(request: Request) {
  try {
    // Check access before reading images or sending anything externally.
    await verifyAccess(request);
    if (!photoProviderEnabled()) throw new PhotoPartsError("Photo analysis is not configured. Add inspected parts manually.", 503);
    const { kind, photos } = readPhotoRequest(await readBoundedJson(request));
    // Recheck before external processing if the order changed during upload.
    await verifyAccess(request);
    return NextResponse.json({ candidates: await analyzePartsPhotos(kind, photos) }, { headers });
  } catch (error) { return failure(error); }
}
