import type { ReactNode } from "react";
import { cookies } from "next/headers";

import { AppShell } from "@/components/layout/app-shell";
import { canOpenCollections } from "@/features/collections/config/permissions";
import { requireCurrentUser } from "@/server/auth/current-user";
import { getRetailDmsAccess } from "@/server/retail-dms/access";
import { canReadTmsReconBoard } from "@/server/tms-recon/read-service";
import {
  resolveWorkspacePreference,
  WORKSPACE_COOKIE_NAME
} from "@/server/auth/workspace-preference";

type AppLayoutProps = {
  children: ReactNode;
};

export default async function AppLayout({ children }: AppLayoutProps) {
  const user = await requireCurrentUser();
  const cookieStore = await cookies();
  const preferredWorkspace = resolveWorkspacePreference(
    user,
    cookieStore.get(WORKSPACE_COOKIE_NAME)?.value
  );

  return <AppShell collectionsNavigation={canOpenCollections(user)} preferredWorkspace={preferredWorkspace} retailDmsNavigation={Boolean(await getRetailDmsAccess(user))} tmsReconNavigation={await canReadTmsReconBoard(user).catch(() => false)} user={user}>{children}</AppShell>;
}

