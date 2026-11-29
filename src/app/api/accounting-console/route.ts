import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { AccountingError, requireAccountingAccess } from "@/server/accounting-console/policy";
import { readAccountingConsole, runAccountingCommand } from "@/server/accounting-console/service";
import { readShadowJournal, runShadowCommand } from "@/server/accounting-console/shadow-journal";
import { findPurchaseVendors, readInventoryPurchases, readPurchaseBills } from "@/server/accounting-console/purchases";
import { readSales } from "@/server/accounting-console/sales";
import { prepareVendorJournal } from "@/server/accounting-console/vendor-postings";
import { runShadowPeriodCommand } from "@/server/accounting-console/shadow-period";
import type { AccountingCommand } from "@/server/accounting-console/workflow";

const headers = { "Cache-Control": "private, no-store" };
const maxBytes = 5_000_000;
const respond = (data: unknown, status = 200) => NextResponse.json(data, { status, headers });
const failure = (error: unknown) => error instanceof AccountingError ? respond({ error: error.message }, error.status)
  : respond({ error: "Accounting Console could not finish this request. Refresh to see the latest saved state." }, 503);

async function requestBody(request: Request): Promise<AccountingCommand> {
  const origin = request.headers.get("origin"), host = request.headers.get("host") ?? new URL(request.url).host;
  if (request.headers.get("sec-fetch-site") === "cross-site") throw new AccountingError("Open Accounting Console in this application before saving.", 403);
  if (origin) {
    let source: URL;
    try { source = new URL(origin); }
    catch { throw new AccountingError("Open Accounting Console in this application before saving.", 403); }
    if (source.host !== host || source.origin !== origin || !["http:", "https:"].includes(source.protocol)) throw new AccountingError("Open Accounting Console in this application before saving.", 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new AccountingError("Send accounting data as JSON.", 415);
  if (Number(request.headers.get("content-length")) > maxBytes) throw new AccountingError("Import a smaller file.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new AccountingError("No accounting data was received.");
  const decoder = new TextDecoder();
  let value = "", bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); throw new AccountingError("Import a smaller file.", 413); }
      value += decoder.decode(part.value, { stream: true });
    }
    value += decoder.decode();
  } finally { reader.releaseLock(); }
  let input: unknown;
  try { input = JSON.parse(value); }
  catch { throw new AccountingError("The request did not contain valid accounting data."); }
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new AccountingError("The request did not contain valid accounting data.");
  return input as AccountingCommand;
}

export async function GET(request: Request) {
  try {
    const access = await requireAccountingAccess(await getCurrentUser());
    const query = new URL(request.url).searchParams;
    const section = query.get("section");
    if (section === "sales") return respond(await readSales(access, query));
    if (section === "bills") return respond(await readPurchaseBills(access, query));
    if (section === "purchase-vendors") return respond(await findPurchaseVendors(access, query));
    if (section === "inventory-purchases") return respond(await readInventoryPurchases(access, query));
    const journalId = query.get("journalId") ?? undefined;
    if (section === "ledger" && journalId !== undefined && !/^[0-9a-f-]{36}$/.test(journalId)) throw new AccountingError("Choose a valid journal.");
    return respond(section === "ledger" || section === "transactions"
      ? await readShadowJournal(access, query.get("asOf") ?? undefined, section === "transactions" ? section : undefined, journalId)
      : await readAccountingConsole(access));
  }
  catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    const access = await requireAccountingAccess(await getCurrentUser());
    const input = await requestBody(request);
    if (input.action === "SHADOW_VENDOR_DRAFT") return respond(await prepareVendorJournal(access, input));
    if (input.action === "SHADOW_LOCK" || input.action === "SHADOW_REOPEN") return respond(await runShadowPeriodCommand(access, input));
    return respond(typeof input.action === "string" && input.action.startsWith("SHADOW_") ? await runShadowCommand(access, input) : await runAccountingCommand(access, input));
  } catch (error) { return failure(error); }
}
