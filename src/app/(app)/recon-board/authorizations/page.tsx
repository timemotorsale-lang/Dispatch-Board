import { notFound } from "next/navigation";
import { requireCurrentUser } from "@/server/auth/current-user";
import { canReadTmsReconBoard } from "@/server/tms-recon/read-service";
import { readReconAuthorizations } from "@/server/tms-recon/authorization-service";
import { AuthorizationsWorkspace } from "@/features/tms-recon/authorizations-workspace";
import type { WorkspaceParams } from "@/server/tms-recon/production-workspace-domain";

export default async function AuthorizationsPage({searchParams}: {searchParams:Promise<WorkspaceParams>}) {
  const actor=await requireCurrentUser("/recon-board/authorizations");
  if(!await canReadTmsReconBoard(actor))notFound();
  return <AuthorizationsWorkspace data={await readReconAuthorizations(actor,await searchParams)}/>;
}
