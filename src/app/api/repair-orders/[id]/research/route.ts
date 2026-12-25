import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { getRepairResearchHandoff } from "@/server/vehicle-identification/repair-research-handoff";

const headers = { "Cache-Control": "private, no-store" };
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const actor = await getCurrentUser();
  if (!actor) return NextResponse.json({ error: "Authentication required." }, { status: 401, headers });
  try {
    const data = await getRepairResearchHandoff(actor, (await params).id);
    return data ? NextResponse.json(data, { headers }) : NextResponse.json({ error: "Research access restricted." }, { status: 403, headers });
  } catch {
    return NextResponse.json({ error: "Repair research unavailable." }, { status: 503, headers });
  }
}
