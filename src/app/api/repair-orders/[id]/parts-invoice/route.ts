import { NextResponse } from "next/server";
import { repairOrderAttachmentTypes } from "@/lib/repair-order-attachments";
import { getCurrentUser } from "@/server/auth/current-user";
import { attachPartsInvoice, getAttachedPartsInvoiceOriginal, readAttachedPartsInvoice, RepairPartsInvoiceError, saveRepairPartsInvoice } from "@/server/repair-parts-invoice/service";

export const runtime = "nodejs";
export const maxDuration = 300;

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const safe = error instanceof RepairPartsInvoiceError ||
    /^(?:Check |The invoice review |Confirm |Enter the invoice date|Review |Part .* appears twice|The parts total |The printed figures |Choose |Attachments |Uploads are not enabled|Vehicle capability required|Open repair order and active part|Use 1-|Reading time limit|The document contents )/.test(message);
  if (message.startsWith("Purchase order duplicate-control")) {
    return NextResponse.json({ error: "Related parts are already on file. Check Parts Operations before recording this invoice. The original is attached and no new parts were saved." }, { status: 409 });
  }
  return NextResponse.json({ error: safe ? message : "This action could not finish. Saved attachments are still on the repair order. Retry, or try a clearer copy." },
    { status: error instanceof RepairPartsInvoiceError ? error.status : message.startsWith("Vehicle capability required") ? 403 : safe ? 400 : 500 });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getCurrentUser();
    const { id } = await params;
    if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
      return NextResponse.json(await attachPartsInvoice(actor, id, await request.formData()), { status: 201 });
    }
    const body = await request.json();
    if (body?.action === "read" && typeof body.evidenceId === "string" && body.evidenceId.length <= 100) {
      return NextResponse.json(await readAttachedPartsInvoice(actor, id, body.evidenceId));
    }
    if (body?.action === "save") return NextResponse.json(await saveRepairPartsInvoice(actor, id, body.review));
    return NextResponse.json({ error: "Choose whether to read or save the invoice." }, { status: 400 });
  } catch (error) {
    return failure(error);
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const evidenceId = new URL(request.url).searchParams.get("original");
    if (!evidenceId || evidenceId.length > 100) return NextResponse.json({ error: "Choose an attached original." }, { status: 400 });
    const evidence = await getAttachedPartsInvoiceOriginal(await getCurrentUser(), (await params).id, evidenceId);
    if (!repairOrderAttachmentTypes.some(type => type === evidence.contentType)) return NextResponse.json({ error: "This file type is unavailable for preview." }, { status: 415 });
    return new NextResponse(evidence.content, { headers: {
      "cache-control": "private, no-store", "content-disposition": "inline", "content-type": evidence.contentType,
      "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
    } });
  } catch (error) { return failure(error); }
}
