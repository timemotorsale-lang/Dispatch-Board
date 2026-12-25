import { getCurrentUser } from "@/server/auth/current-user";
import { commandPrintHtml, parseCommandExport } from "@/features/collections/domain/command-export";
import { commandExportCsv, getCommandExport } from "@/features/collections/server/command-export-service";
import { assertModuleOn, collectionsErrorResponse, requireSameOrigin } from "@/features/collections/server/http";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const query = parseCommandExport(new URL(request.url).searchParams);
    const report = await getCommandExport(await getCurrentUser(), query);
    const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
    return query.format === "csv"
      ? new Response(commandExportCsv(report), { headers: { ...headers, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename=collections-${query.sheet}-${query.table}.csv` } })
      : new Response(commandPrintHtml(report), { headers: { ...headers, "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" } });
  } catch (error) { return collectionsErrorResponse(error); }
}
