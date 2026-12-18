import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { prisma } from "@/server/db/client";
import { diagnosticDraftPayload } from "@/lib/diagnostic-draft";
import { getRepairOrderDetail } from "@/server/repair-order/service";
import { workdayDate } from "@/lib/workday-activity";
import { assertPreliminaryQuoteContext } from "@/server/diagnostics/preliminary-quote-context";

function isArchivedDraft(draft: { content: Prisma.JsonValue }) {
  const content = draft.content;
  return Boolean(content && typeof content === "object" && !Array.isArray(content) && "archivedAt" in content);
}

export async function GET(request?: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const query = request ? new URL(request.url).searchParams : null;
  const id = query?.get("id") ?? null;
  const headers = { "Cache-Control": "private, no-store" };
  if (id !== null) {
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) return NextResponse.json({ error: "Choose a saved quote to open." }, { status: 400, headers });
    const unavailable = () => NextResponse.json({ error: "Saved quote was not found or is outside your access." }, { status: 404, headers });
    const draft = await prisma.diagnosticWorkspaceDraft.findFirst({
      where: { id, userId: user.id },
      select: { id: true, version: true, title: true, content: true },
    });
    if (!draft) return unavailable();
    const content = draft.content;
    const ro = content && typeof content === "object" && !Array.isArray(content) ? content.ro : null;
    let linkedOrderId: string | null = null;
    if (ro !== null && ro !== undefined) {
      if (typeof ro !== "object" || Array.isArray(ro) || typeof ro.id !== "string") return unavailable();
      linkedOrderId = ro.id;
      try { await getRepairOrderDetail(user, linkedOrderId); }
      catch { return unavailable(); }
    }
    const requestedOrderId = query?.get("repairOrderId") ?? null;
    if (requestedOrderId !== null && requestedOrderId !== linkedOrderId) {
      return NextResponse.json({ error: "This saved quote does not belong to the requested repair order. Open it from saved work or verify the link." }, { status: 409, headers });
    }
    return NextResponse.json({ draft, archived: isArchivedDraft(draft) }, { headers });
  }
  const records = await prisma.diagnosticWorkspaceDraft.findMany({ where: { userId: user.id }, orderBy: { updatedAt: "desc" }, take: 60 });
  const drafts = records.filter(draft => !isArchivedDraft(draft)).slice(0, 30);
  return NextResponse.json({ drafts }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) return NextResponse.json({ error: "Choose a saved quote to archive." }, { status: 400 });
  const current = await prisma.diagnosticWorkspaceDraft.findFirst({ where: { id, userId: user.id } });
  if (!current) return NextResponse.json({ archived: 0 });
  if (isArchivedDraft(current)) return NextResponse.json({ archived: 1, preserved: true });
  const archivedAt = new Date().toISOString();
  const content = current.content && typeof current.content === "object" && !Array.isArray(current.content)
    ? { ...current.content, archivedAt, archivedByUserId: user.id, archiveReason: "Removed from active saved quote list. Preserved for customer and inventory estimate history." }
    : { archivedAt, archivedByUserId: user.id, archiveReason: "Removed from active saved quote list. Original draft content was not an object.", originalContent: current.content };
  await prisma.$transaction(async tx => {
    await tx.diagnosticWorkspaceDraft.updateMany({
      where: { id, userId: user.id, version: current.version },
      data: {
        content: content as Prisma.InputJsonObject,
        contentHash: createHash("sha256").update(JSON.stringify(content)).digest("hex"),
        title: current.title.startsWith("Archived - ") ? current.title : `Archived - ${current.title}`.slice(0, 200),
        version: { increment: 1 }
      }
    });
    const date = new Date(`${workdayDate(new Date())}T00:00:00Z`);
    const board = await tx.boardDay.upsert({ where: { date }, create: { date }, update: {} });
    await tx.activityEvent.create({ data: {
      actorUserId: user.id,
      boardDayId: board.id,
      eventType: "diagnostic.quote_archived",
      message: `Archived saved preliminary quote: ${current.title}. Record preserved for history.`,
      metadata: { sourceType: "DIAGNOSTIC_DRAFT", reportSourceId: `draft:${id}`, sourceModule: "DIAGNOSTICS", sourceHref: "/diagnostics/labor-guide", draftId: id, preserved: true, archivedAt }
    } });
  });
  return NextResponse.json({ archived: 1, preserved: true });
}

export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  try {
    const text = await request.text();
    if (text.length > 210000) throw new Error("Draft is too large.");
    const body = JSON.parse(text);
    if (typeof body.id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(body.id) || !Number.isInteger(body.version) || body.version < 0) throw new Error("Invalid draft identity or version.");
    const content = diagnosticDraftPayload(body.content) as Prisma.InputJsonObject;
    await assertPreliminaryQuoteContext(user, content);
    const ro = content.ro as { id?: unknown } | null;
    if (ro) {
      if (typeof ro.id !== "string") throw new Error("Invalid repair order.");
      await getRepairOrderDetail(user, ro.id);
    }
    const contentHash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
    const title = typeof body.title === "string" ? body.title.slice(0, 200) : "Untitled quote";
    return await prisma.$transaction(async tx => {
    const recordSave = async (version: number) => {
      const date = new Date(`${workdayDate(new Date())}T00:00:00Z`);
      const board = await tx.boardDay.upsert({ where: { date }, create: { date }, update: {} });
      await tx.activityEvent.create({ data: {
        actorUserId: user.id, boardDayId: board.id, eventType: "diagnostic.quote_saved",
        message: `Saved preliminary quote: ${title} (version ${version}). Not an authorization or completed repair.`,
        metadata: { sourceType: "DIAGNOSTIC_DRAFT", reportSourceId: `draft:${body.id}`, sourceModule: "DIAGNOSTICS", sourceHref: ro ? `/diagnostics/labor-guide?repairOrderId=${encodeURIComponent(String(ro.id))}` : "/diagnostics/labor-guide", draftId: body.id, version }
      } });
    };
    const current = await tx.diagnosticWorkspaceDraft.findFirst({ where: { id: body.id, userId: user.id } });
    if (current?.contentHash === contentHash) return NextResponse.json({ version: current.version });
    if (!current && body.version === 0) {
      const created = await tx.diagnosticWorkspaceDraft.create({ data: { id: body.id, userId: user.id, title, content, contentHash } });
      await recordSave(created.version);
      return NextResponse.json({ version: created.version });
    }
    const updated = await tx.diagnosticWorkspaceDraft.updateMany({ where: { id: body.id, userId: user.id, version: body.version }, data: { title, content, contentHash, version: { increment: 1 } } });
    if (!updated.count) return NextResponse.json({ error: "Draft changed in another session. Resume the latest saved draft before editing." }, { status: 409 });
    await recordSave(body.version + 1);
    return NextResponse.json({ version: body.version + 1 });
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to save draft." }, { status: 400 });
  }
}
