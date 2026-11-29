import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { AccountingError, requireAccountingAccess } from "@/server/accounting-console/policy";
import { recordReviewDecision, reviewAccounting } from "@/server/accounting-console/review-service";

const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  try {
    const access = await requireAccountingAccess(await getCurrentUser());
    const origin = request.headers.get("origin");
    const host = request.headers.get("host") ?? new URL(request.url).host;
    let source: URL | undefined;
    try { if (origin) source = new URL(origin); } catch { /* rejected below */ }
    if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && (!source || source.host !== host || source.origin !== origin ||
      !["http:", "https:"].includes(source.protocol)))) throw new AccountingError("Open Accounting Console before requesting review assistance.", 403);
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new AccountingError("Send a current accounting record.", 415);
    const reader = request.body?.getReader();
    if (!reader) throw new AccountingError("Send a current accounting record.");
    const decoder = new TextDecoder();
    let body = "", size = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > 2048) { await reader.cancel(); throw new AccountingError("The review request is too large.", 413); }
        body += decoder.decode(part.value, { stream: true });
      }
      body += decoder.decode();
    } finally { reader.releaseLock(); }
    let input: Record<string, unknown>;
    try { input = JSON.parse(body); } catch { throw new AccountingError("Send a valid review request."); }
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new AccountingError("Send a valid review request.");
    if (input.action === "suggest") return json(await reviewAccounting(access, input));
    if (input.action === "decision") return json(await recordReviewDecision(access, input));
    throw new AccountingError("Choose a review action.");
  } catch (error) {
    return error instanceof AccountingError ? json({ error: error.message }, error.status)
      : json({ error: "Review assistance is unavailable. Continue with the regular accounting controls." }, 503);
  }
}
