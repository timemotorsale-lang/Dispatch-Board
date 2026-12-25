import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { CreditDisputesScreen } from "@/features/collections/ui/credit-disputes-screen";
import { getDisputesWorkbench } from "@/features/collections/server/credit-disputes";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";

export default async function CreditDisputesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCollectionsPage("VIEW");
  const params = await searchParams;
  const get = (key: string) => typeof params[key] === "string" ? params[key] : undefined;
  const data = await getDisputesWorkbench(user, { q: get("q"), view: get("view"), page: Number(get("page")), caseId: get("case"), accountId: get("account") });
  return <CollectionsFrame section="servicing" title="Credit disputes" description="Document direct customer disputes, investigate source evidence and track manager resolution.">
    <CreditDisputesScreen key={JSON.stringify([data.q, data.view, data.page, data.detail?.currentId, data.selectedAccount?.id])} data={data} />
  </CollectionsFrame>;
}
