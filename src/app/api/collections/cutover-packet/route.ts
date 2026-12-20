import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { getCutoverPacket, saveCutoverPacket } from "@/features/collections/server/cutover-packet";

export async function GET() {
  try { assertModuleOn(); return collectionsJson(await getCutoverPacket(await getCurrentUser())); }
  catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try { assertModuleOn(); requireSameOrigin(request); return collectionsJson(await saveCutoverPacket(await getCurrentUser(), await readJsonBody(request, 8000))); }
  catch (error) { return collectionsErrorResponse(error); }
}
