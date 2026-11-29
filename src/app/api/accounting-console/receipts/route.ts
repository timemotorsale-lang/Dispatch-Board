import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { AccountingError, requireAccountingAccess } from "@/server/accounting-console/policy";
import { listReceipts, maxReceiptBytes, originalReceipt, receiptsForSource, saveReceipt, scanReceipt, updateReceipt } from "@/server/accounting-console/receipt-evidence";

export const runtime = "nodejs";
export const maxDuration = 300;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const send = (value: unknown, status = 200) => NextResponse.json(value, { status, headers });
const failure = (error: unknown) => error instanceof AccountingError ? send({ error: error.message }, error.status)
  : send({ error: "Receipts could not finish this request. Refresh and try again." }, 503);
const access = async () => requireAccountingAccess(await getCurrentUser());

async function readBytes(request: Request, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) throw new AccountingError("Choose a receipt no larger than 5 MB.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new AccountingError("Choose a receipt or enter its details.");
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > limit) { await reader.cancel(); throw new AccountingError("The request is too large.", 413); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, length);
}
export async function GET(request: Request) {
  try {
    const scoped = await access();
    const query = new URL(request.url).searchParams;
    if (query.has("original")) {
      const row = await originalReceipt(scoped, query.get("original"));
      return new Response(new Uint8Array(row.original), { headers: { ...headers, "Content-Type": row.contentType,
        "Content-Security-Policy": "sandbox", "Content-Disposition": "attachment; filename*=UTF-8''" +
          encodeURIComponent(row.fileName).replace(/['()*]/g, value => "%" + value.charCodeAt(0).toString(16)) } });
    }
    const target = query.get("target");
    if (target !== null) return send(await receiptsForSource(scoped, query.get("kind"), target));
    const page = Number(query.get("page") ?? 0);
    if (!Number.isSafeInteger(page) || page < 0 || page > 10000) throw new AccountingError("Choose a valid inbox page.");
    return send(await listReceipts(scoped, query.get("view") === "attached", page));
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    const scoped = await access();
    const url = new URL(request.url);
    const origin = request.headers.get("origin"), host = request.headers.get("host") ?? url.host;
    const site = request.headers.get("sec-fetch-site");
    let source: URL | undefined;
    try { if (origin) source = new URL(origin); } catch { /* rejected below */ }
    if (site === "cross-site" || (origin && (!source || source.host !== host || source.origin !== origin || !["http:", "https:"].includes(source.protocol)))) {
      throw new AccountingError("Open Accounting Console before saving a receipt.", 403);
    }
    if (url.searchParams.has("upload")) {
      if (request.headers.get("content-type") !== "application/octet-stream") throw new AccountingError("Choose a receipt file to upload.", 415);
      let name = "Receipt";
      try { name = decodeURIComponent(request.headers.get("x-receipt-name") ?? name); } catch { /* use the fallback name */ }
      return send(await saveReceipt(scoped, await readBytes(request, maxReceiptBytes), name));
    }
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new AccountingError("Send reviewed receipt details.", 415);
    let input: Record<string, unknown>;
    const bytes = await readBytes(request, 8000);
    try { input = JSON.parse(bytes.toString("utf8")); } catch { throw new AccountingError("Enter valid receipt details."); }
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new AccountingError("Enter valid receipt details.");
    if (input.action === "scan") return send(await scanReceipt(scoped, input.id));
    if (input.action !== "match" && input.action !== "attach") throw new AccountingError("Choose a receipt action.");
    return send(await updateReceipt(scoped, input));
  } catch (error) { return failure(error); }
}
