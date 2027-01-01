import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { getVehicleJourney } from "@/server/inventory-unit/journey-service";
import { getVehicleSalesMedia } from "@/server/vehicle-360/service";
import { EvidenceRequestTooLarge, readEvidenceRequestJson } from "@/server/vehicle-360/request-body";
import { videoDrafts } from "@/lib/sales-video-assistant";
import { chooseVideoDraft, narrateVideo, videoAiEnabled, VideoAiError } from "@/server/vehicle-360/video-ai-provider";

const headers = { "Cache-Control": "no-store" };
async function draftsForVehicle(vehicleId: unknown) {
  const actor = await getCurrentUser();
  if (!actor) throw new VideoAiError("Authentication required.", 401);
  if (typeof vehicleId !== "string" || !vehicleId || vehicleId.length > 100) throw new VideoAiError("Vehicle ID required.", 400);
  const journey = await getVehicleJourney(actor, vehicleId);
  if (!journey?.unit || !journey.access.inventory) throw new VideoAiError("Inventory access required.", 403);
  const media = await getVehicleSalesMedia(actor, vehicleId);
  if (!media.canManage) throw new VideoAiError("Media editing permission required.", 403);
  if (!media.items.some(item => item.href && item.contentType.startsWith("image/"))) throw new VideoAiError("Add advertising photos first.", 400);
  return videoDrafts({ ...journey.vehicle, mileage: journey.odometer?.source === "REGISTRY" ? journey.odometer.reading : null, mileageUnit: journey.odometer?.unit });
}
function fail(error: unknown) {
  return NextResponse.json({ error: error instanceof VideoAiError ? error.message : "Video assistant unavailable. Use local video tools." }, { status: error instanceof VideoAiError ? error.status : error instanceof EvidenceRequestTooLarge ? 413 : 500, headers });
}
export async function GET(request: Request) {
  try {
    const drafts = await draftsForVehicle(new URL(request.url).searchParams.get("vehicleId"));
    return NextResponse.json({ drafts, enabled: videoAiEnabled() }, { headers });
  } catch (error) { return fail(error); }
}
export async function POST(request: Request) {
  try {
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw new VideoAiError("Use JSON.", 415);
    const body = await readEvidenceRequestJson(request, 4096);
    const drafts = await draftsForVehicle(body.vehicleId);
    if (body.action === "draft") return NextResponse.json({ script: await chooseVideoDraft(drafts) }, { headers });
    if (body.action === "narration") {
      const audio = await narrateVideo(drafts, body.script, body.voice);
      return new Response(new Uint8Array(audio), { headers: { ...headers, "Content-Type": "audio/mpeg", "X-Content-Type-Options": "nosniff" } });
    }
    throw new VideoAiError("Invalid video action.", 400);
  } catch (error) { return fail(error); }
}
