import { NextResponse } from "next/server";
import { prisma } from "@/server/db/client";
import { collectionsAccess, recordAccountEvent } from "@/features/collections/server/access";

import { getCurrentUser } from "@/server/auth/current-user";
import { DASHBOARD_TABLES, dashboardCsv, getDashboard, getKpis, type DashboardTable } from "@/features/collections/server/dashboard-service";
import { assertModuleOn, collectionsErrorResponse, collectionsJson } from "@/features/collections/server/http";

export async function GET(request: Request) {
  try {
    assertModuleOn();
    const params = new URL(request.url).searchParams;
    const user = await getCurrentUser();
    const data = { ...(await getDashboard(user)), kpis: await getKpis(user) };
    const table = params.get("table") as DashboardTable | null;
    if (params.get("format") === "csv" && table && DASHBOARD_TABLES.includes(table)) {
      const access = await collectionsAccess(user, "VIEW_DASHBOARD");
      await recordAccountEvent(prisma, { organizationId: access.organizationId, userId: access.actor.id, type: "COLLECTIONS_EXPORT", reason: "Dashboard CSV", after: { table, asOf: data.tiles.lastImportAsOf } });
      return new NextResponse(dashboardCsv(data, table), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename=collections-${table}.csv`, "cache-control": "no-store" } });
    }
    return collectionsJson(data);
  } catch (error) { return collectionsErrorResponse(error); }
}
