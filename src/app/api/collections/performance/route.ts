import { getCurrentUser } from "@/server/auth/current-user";
import { assertModuleOn, collectionsJson, collectionsErrorResponse, requireSameOrigin, readJsonBody } from "@/features/collections/server/http";
import { getPortfolioPerformance, getPerformanceAgingDetail, getPerformanceScheduleTotals, savePerformanceTarget } from "@/features/collections/server/performance-service";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    const raw=Object.fromEntries(new URL(request.url).searchParams),actor=await getCurrentUser();
    if(raw.report==="aging")return collectionsJson(await getPerformanceAgingDetail(actor,raw));
    if(raw.report==="schedules")return collectionsJson(await getPerformanceScheduleTotals(actor,raw));
    return collectionsJson(await getPortfolioPerformance(actor,raw,true));
  } catch (error) { return collectionsErrorResponse(error); }
}
export async function POST(request: Request) {
  try {
    assertModuleOn();
    requireSameOrigin(request);
    return collectionsJson(await savePerformanceTarget(await getCurrentUser(), await readJsonBody(request, 4096)));
  } catch (error) { return collectionsErrorResponse(error); }
}
