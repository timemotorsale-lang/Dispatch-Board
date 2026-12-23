import { hasCollectionsPermission } from "@/features/collections/config/permissions";
import { getDashboard, getKpis } from "@/features/collections/server/dashboard-service";
import { requireCollectionsPage } from "@/features/collections/server/page-gate";
import { CollectionsFrame } from "@/features/collections/ui/collections-frame";
import { DashboardScreen } from "@/features/collections/ui/dashboard-screen";
import { PortfolioPerformanceCenter } from "@/features/collections/ui/performance-screen";

export default async function CollectionsDashboardPage({searchParams}:{searchParams?:Promise<Record<string,string|string[]|undefined>>}) {
  const user = await requireCollectionsPage("VIEW_DASHBOARD");
  const query=(await searchParams)??{};
  const initial=Object.fromEntries(Object.entries(query).filter((entry):entry is [string,string]=>typeof entry[1]==="string"));
  const [data, kpis] = await Promise.all([getDashboard(user), getKpis(user)]);
  return (
    <CollectionsFrame section="dashboard" title="Collections performance" compact>
      <PortfolioPerformanceCenter initial={initial} currentDashboard={<DashboardScreen data={data} kpis={kpis} canImport={hasCollectionsPermission(user, "IMPORT")} />} />
    </CollectionsFrame>
  );
}
