import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";
import { loadOpeningBalances } from "@/features/collections/server/migration-service";
import { addReconciliationNote, getReconciliation, RECONCILIATION_FILTERS, runReconciliationNow, saveReconciliationReview, type ReconciliationFilter } from "@/features/collections/server/reconciliation-service";
import { saveSourceEvidence } from "@/features/collections/server/source-evidence";


export async function GET(request: Request) {
  try {
    assertModuleOn();
    const query = new URL(request.url).searchParams;
    const f = query.get("filter");
    return collectionsJson(await getReconciliation(await getCurrentUser(), RECONCILIATION_FILTERS.includes(f as ReconciliationFilter) ? f as ReconciliationFilter : "DIFFERENT", Number(query.get("page") ?? "1")));
  } catch (error) { return collectionsErrorResponse(error); }
}

/** Actions: RUN (check now), REVIEW (record dated evidence), NOTE (legacy informational note), OPENING_BALANCES (dry run or load). */
export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    const body = await readJsonBody(request);
    const user = await getCurrentUser();
    if (body.action === "RUN") return collectionsJson(await runReconciliationNow(user));
    if (body.action === "REVIEW") return collectionsJson(await saveReconciliationReview(user, String(body.accountId ?? ""), body));
    if (body.action === "SOURCE_EVIDENCE") return collectionsJson(await saveSourceEvidence(user, String(body.accountId ?? ""), String(body.transactionId ?? ""), body));
    if (body.action === "NOTE") return collectionsJson(await addReconciliationNote(user, String(body.accountId ?? ""), String(body.note ?? "")));
    if (body.action === "OPENING_BALANCES") return collectionsJson(await loadOpeningBalances(user, { dryRun: body.dryRun !== false }));
    return collectionsJson({ error: "Unknown action." }, 400);
  } catch (error) { return collectionsErrorResponse(error); }
}
