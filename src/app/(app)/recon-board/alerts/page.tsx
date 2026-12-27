import {notFound} from "next/navigation";
import {requireCurrentUser} from "@/server/auth/current-user";
import {canReadTmsReconBoard} from "@/server/tms-recon/read-service";
import {reconInternalAlertsEnabled} from "@/server/tms-recon/alert-domain";
import {listReconAlerts} from "@/server/tms-recon/alert-service";
import {AlertWorkspace} from "@/features/tms-recon/alert-workspace";

import {getReconStaffSummaryPreference} from "@/server/tms-recon/staff-summary";

export default async function AlertsPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const actor=await requireCurrentUser("/recon-board/alerts");
  if(!reconInternalAlertsEnabled()||!(await canReadTmsReconBoard(actor)))notFound();
  const include=(await searchParams).acknowledged==="1";
  return <AlertWorkspace alerts={await listReconAlerts(actor,include)} includeAcknowledged={include} staffSummary={await getReconStaffSummaryPreference(actor)}/>;
}
