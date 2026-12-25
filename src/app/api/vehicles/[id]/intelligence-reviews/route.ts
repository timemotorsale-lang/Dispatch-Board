import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { listIntelligenceReviews, recordIntelligenceReview } from "@/server/vehicle-identification/nhtsa-intelligence-reviews";
const noStore = { "Cache-Control": "no-store" };
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers: noStore });
  try { return NextResponse.json(await listIntelligenceReviews(actor, (await params).id, new URL(request.url).searchParams.get("caseId") || undefined), { headers: noStore }); }
  catch { return NextResponse.json({ error: "Review history unavailable or access restricted." }, { status: 403, headers: noStore }); }
}
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers: noStore });
  try {
    const value = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid review request.");
    return NextResponse.json(await recordIntelligenceReview(actor, (await params).id, value), { headers: noStore });
  } catch (error) { const message = error instanceof Error && !error.message.includes("prisma") ? error.message : "Review could not be saved."; return NextResponse.json({ error: message }, { status: 400, headers: noStore }); }
}
