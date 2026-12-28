import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { isRoutePermittedForUser } from "@/server/auth/navigation";
import { canWorkInsuranceClaims } from "@/server/claims-workspace/service";
import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { canReadTmsReconBoard, getTmsReconBoard, getTmsReconReadScope, hasConstrainedReconGrant } from "@/server/tms-recon/read-service";
import { normalizeReconBoardQuery } from "@/server/tms-recon/projection";
import { prisma } from "@/server/db/client";
import { normalizeReconSettings } from "@/server/tms-recon/settings";
import { isGeneralManager } from "@/server/policies/access";
import { allowedDispatch,getReconWorkload } from "@/server/tms-recon/workload-service";
import { reconInternalAlertsEnabled } from "@/server/tms-recon/alert-domain";
import { ReconBoard } from "@/features/tms-recon/recon-board";
import { defaultReconRoleQuery } from "@/features/tms-recon/role-defaults";

export async function renderReconPage(searchParams: Promise<Record<string, string | string[] | undefined>>, searchResults = false, customerShop = false) {
  const user = await requireCurrentUser(customerShop ? "/recon-board/customer-shop" : searchResults ? "/recon-board/search" : "/recon-board");
  if (!(await canReadTmsReconBoard(user))) notFound();
  const params = await searchParams;
  const page = Number(params.page ?? 1);
  const scope=await getTmsReconReadScope(user);
  const rows=await prisma.tmsReconSettings.findMany({where:{organizationId:scope.organizationId,locationId:{in:scope.locationIds}}});
  const workload=await getReconWorkload(scope,new Map(rows.map(row=>[row.locationId,normalizeReconSettings(row.config)])));
  const priorityOverrideLocations=workload.filter(w=>allowedDispatch(scope.user,scope.grants,w.locationId,new Date())&&(isGeneralManager(scope.user)||w.dispatcher.dispatcher?.userId===scope.user.id)).map(w=>w.locationId);
  const query=customerShop ? normalizeReconBoardQuery({...params,vehicleType:"CUSTOMER_REPAIR",lane:undefined}) : (!searchResults && Object.keys(params).length===0) ? defaultReconRoleQuery(user.roles) : normalizeReconBoardQuery(params);
  const board=await getTmsReconBoard(user,{...query,customerShop,page:Number.isSafeInteger(page)&&page>0?page:1,priorityOverrideLocations});
  const tools = customerShop ? [
    {label:"Insurance claims / warranty recovery",href:"/vehicles/claims-desk",allowed:canWorkInsuranceClaims(user)},
    {label:"Plan service appointment",href:"/appointments?view=calendar&action=new&purpose=repair&returnTo=%2Frecon-board%2Fcustomer-shop",allowed:board.canCreate},
    {label:"Labor Guide",href:"/diagnostics/labor-guide?returnTo=%2Frecon-board%2Fcustomer-shop",allowed:true},
    {label:"Diagnostics",href:"/diagnostics",allowed:true},
    {label:"Comebacks & repair concerns",href:"/vehicles/comebacks",allowed:true},
  ].filter(tool=>tool.allowed&&isRoutePermittedForUser(user,tool.href)).map(({label,href})=>({label,href})) : [];
  const canViewPartsWorkspace = isRoutePermittedForUser(user,"/vehicles/parts-operations") && scope.hasFullRepairScope && [null, ...scope.locationIds].every(locationId => !hasConstrainedReconGrant(scope.grants,"PARTS_VIEW",locationId,new Date()) && evaluateVehicleCapability({actor:user, grants:scope.grants, locationId, capability:"PARTS_VIEW"}).allowed);
  return <ReconBoard canViewPartsWorkspace={canViewPartsWorkspace} customerShop={customerShop} customerTools={tools} searchResults={searchResults || Boolean(board.query.queue) || (customerShop && Boolean(board.query.q))} preferenceScope={scope.organizationId+":"+user.id} board={board} workload={workload} alertsEnabled={reconInternalAlertsEnabled()} initialView={params.view === "board" ? "board" : "list"} />;
}
