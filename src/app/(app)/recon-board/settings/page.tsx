import {notFound} from "next/navigation";
import {requireCurrentUser} from "@/server/auth/current-user";
import {canReadTmsReconBoard} from "@/server/tms-recon/read-service";
import {getReconSettingsAuthority,listReconSettings} from "@/server/tms-recon/settings-service";
import {ReconSettingsWorkspace} from "@/features/tms-recon/settings-workspace";
export default async function ReconSettingsPage(){
  const user=await requireCurrentUser("/recon-board/settings");
  if(!await canReadTmsReconBoard(user))notFound();
  const authority=await getReconSettingsAuthority(user);
  if(!authority.allowed.length)notFound();
  return <ReconSettingsWorkspace locations={await listReconSettings(user)}/>;
}
