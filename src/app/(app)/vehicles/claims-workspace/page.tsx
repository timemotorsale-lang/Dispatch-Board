import { redirect } from "next/navigation";

import { ExternalClaimFollowUpWorkspace } from "@/features/inventory/external-claim-follow-up";
import { ClaimsWorkspaceReview } from "@/features/inventory/claims-workspace-review";
import { requireCurrentUser } from "@/server/auth/current-user";
import { claimsWorkspaceDependencies } from "@/server/claims-workspace/repository-factory";
import { ClaimsWorkspaceError, getClaimWorkspaceReadModel } from "@/server/claims-workspace/service";

export default async function ClaimsWorkspacePage({
  searchParams
}: {
  searchParams?: Promise<{ claimId?: string; authorization?: string; tool?: string }>;
}) {
  const user = await requireCurrentUser();
  const params = await searchParams;
  if (!params?.claimId) redirect("/vehicles/claims-desk");

  let model;
  try {
    model = await getClaimWorkspaceReadModel(user, params.claimId, await claimsWorkspaceDependencies());
  } catch (error) {
    if (error instanceof ClaimsWorkspaceError && error.code === "CLAIM_NOT_FOUND") redirect("/vehicles/claims-desk");
    return <ClaimsWorkspaceReview loadError="Claim data could not be loaded. The workspace opened in safe mode so staff can continue with general claim tasks." />;
  }

  if (model.claim.externalFollowUp) {
    const { prisma } = await import("@/server/db/client");
    const owner = model.claim.ownerUserId === user.id ? user : await prisma.user.findUnique({
      where: { id: model.claim.ownerUserId }, select: { name: true },
    }).catch(() => null);
    return <ExternalClaimFollowUpWorkspace initial={model} ownerName={owner?.name} />;
  }
  return <ClaimsWorkspaceReview model={model} authorizationRequested={params.authorization === "1"} requestedTool={params.tool} />;
}
