import {notFound} from "next/navigation";
import {requireCurrentUser} from "@/server/auth/current-user";
import {canReadTmsReconBoard} from "@/server/tms-recon/read-service";
import {readOutsideVendors} from "@/server/tms-recon/production-workspace-service";
import {OutsideVendorsWorkspace} from "@/features/tms-recon/production-workspaces";
import type {WorkspaceParams} from "@/server/tms-recon/production-workspace-domain";

export default async function OutsideVendorsPage({searchParams}:{searchParams:Promise<WorkspaceParams>}) {
  const actor=await requireCurrentUser("/recon-board/vendors");
  if(!await canReadTmsReconBoard(actor))notFound();
  return <OutsideVendorsWorkspace data={await readOutsideVendors(actor,await searchParams)}/>;
}
