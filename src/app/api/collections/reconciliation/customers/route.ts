import { getCurrentUser } from "@/server/auth/current-user";
import { confirmCustomerReconciliation, listCustomerReconciliation, summarizeCustomerReconciliation } from "@/features/collections/server/customer-reconciliation";
import { assertModuleOn, collectionsErrorResponse, collectionsJson, readJsonBody, requireSameOrigin } from "@/features/collections/server/http";

export async function GET() {
  try {
    assertModuleOn();
    const rows = await listCustomerReconciliation(await getCurrentUser());
    return collectionsJson({ rows, summary: summarizeCustomerReconciliation(rows) });
  } catch (error) { return collectionsErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await confirmCustomerReconciliation(await getCurrentUser(), await readJsonBody(request, 4096)));
  } catch (error) { return collectionsErrorResponse(error); }
}
