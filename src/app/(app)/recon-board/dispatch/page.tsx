import {notFound} from "next/navigation";
import {requireCurrentUser} from "@/server/auth/current-user";
import {canReadTmsReconBoard} from "@/server/tms-recon/read-service";
import {readShopDispatch} from "@/server/tms-recon/production-workspace-service";
import {ShopDispatchWorkspace} from "@/features/tms-recon/production-workspaces";
import type {WorkspaceParams} from "@/server/tms-recon/production-workspace-domain";

export default async function ShopDispatchPage({searchParams}:{searchParams:Promise<WorkspaceParams>}) {
  const actor=await requireCurrentUser("/recon-board/dispatch");
  if(!await canReadTmsReconBoard(actor))notFound();
  return <ShopDispatchWorkspace data={await readShopDispatch(actor,await searchParams)}/>;
}
