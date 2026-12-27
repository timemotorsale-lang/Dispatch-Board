import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { canReadTmsReconBoard, getTmsReconBoard, getTmsReconReadScope } from "@/server/tms-recon/read-service";
import { normalizeReconBoardQuery } from "@/server/tms-recon/projection";
import { prisma } from "@/server/db/client";
import { normalizeReconSettings } from "@/server/tms-recon/settings";
import { isGeneralManager } from "@/server/policies/access";
import { allowedDispatch,getReconWorkload } from "@/server/tms-recon/workload-service";
import { reconInternalAlertsEnabled } from "@/server/tms-recon/alert-domain";
import { ReconBoard } from "@/features/tms-recon/recon-board";
import { defaultReconRoleQuery } from "@/features/tms-recon/role-defaults";

export async function renderReconPage(searchParams: Promise<Record<string, string | string[] | undefined>>, searchResults = false) {
  const user = await requireCurrentUser(searchResults ? "/recon-board/search" : "/recon-board");
  if (!(await canReadTmsReconBoard(user))) notFound();
  const params = await searchParams;
  const page = Number(params.page ?? 1);
  const scope=await getTmsReconReadScope(user);
  const rows=await prisma.tmsReconSettings.findMany({where:{organizationId:scope.organizationId,locationId:{in:scope.locationIds}}});
  const workload=await getReconWorkload(scope,new Map(rows.map(row=>[row.locationId,normalizeReconSettings(row.config)])));
  const priorityOverrideLocations=workload.filter(w=>allowedDispatch(scope.user,scope.grants,w.locationId,new Date())&&(isGeneralManager(scope.user)||w.dispatcher.dispatcher?.userId===scope.user.id)).map(w=>w.locationId);
  const query=(!searchResults && Object.keys(params).length===0) ? defaultReconRoleQuery(user.roles) : normalizeReconBoardQuery(params);
  const board=await getTmsReconBoard(user,{...query,page:Number.isSafeInteger(page)&&page>0?page:1,priorityOverrideLocations});
  return <ReconBoard searchResults={searchResults || Boolean(board.query.queue)} preferenceScope={scope.organizationId+":"+user.id} board={board} workload={workload} alertsEnabled={reconInternalAlertsEnabled()} initialView={params.view === "board" ? "board" : "list"} />;
}
