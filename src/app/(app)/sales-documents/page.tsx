import { requireCurrentUser } from "@/server/auth/current-user";
import { SalesDocumentsWorkspace } from "@/features/sales-documents/sales-documents-workspace";
import { listSalesDocumentJackets, getSalesDocumentJacket, requireSalesDocumentsUser } from "@/server/sales-documents/service";
import { phoneAppOrigin } from "@/lib/phone-document-handoff";
import { findSoldPaperworkForJacket, readSoldDealPaperwork } from "@/server/sales-documents/dashboard-operations";

export default async function SalesDocumentsPage({ searchParams }: { searchParams: Promise<{ draftId?: string; jacketId?: string; customerId?: string; q?: string; requirementId?: string; scan?: string }> }) {
  const params = await searchParams;
  const returnQuery = new URLSearchParams();
  if (params.draftId) returnQuery.set("draftId", params.draftId);
  else if (params.jacketId) returnQuery.set("jacketId", params.jacketId);
  if (params.requirementId) returnQuery.set("requirementId", params.requirementId);
  if (params.scan === "1") returnQuery.set("scan", "1");
  const actor = await requireCurrentUser("/sales-documents" + (returnQuery.size ? `?${returnQuery}` : ""));
  let error = "", jackets = null, selected = null, canWaive = false;
  let soldDeal: Awaited<ReturnType<typeof readSoldDealPaperwork>> | undefined;
  try {
    if (params.draftId) {
      const deal = await readSoldDealPaperwork(actor, params.draftId);
      if (deal.jacketId) selected = await getSalesDocumentJacket(actor, deal.jacketId);
      soldDeal = deal;
    } else if (params.jacketId) {
      const jacket = await getSalesDocumentJacket(actor, params.jacketId);
      soldDeal = await findSoldPaperworkForJacket(actor, jacket.id);
      selected = jacket;
    }
    else jackets = await listSalesDocumentJackets(actor, params.q, "", params.customerId);
    try { requireSalesDocumentsUser(actor, true); canWaive = true; } catch { /* Staff can review; exceptions require elevated access. */ }
  } catch (caught) { error = caught instanceof Error ? caught.message : "Sales Documents is unavailable."; }
  return <SalesDocumentsWorkspace key={params.draftId || params.jacketId || "jacket-list"} soldDeal={soldDeal} initialJackets={jackets ?? []} initialSelected={selected} initialError={error} requestedJacket={Boolean(params.draftId || params.jacketId)} canWaive={canWaive} initialQuery={params.q} customerId={params.customerId} initialRequirementId={params.requirementId} initialScan={params.scan === "1"} phoneOrigin={phoneAppOrigin(process.env.AUTH_PUBLIC_BASE_URL ?? "") ?? ""} />;
}
