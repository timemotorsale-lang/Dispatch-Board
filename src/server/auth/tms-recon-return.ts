import type { AuthenticatedUser } from "./store";
import { isRoutePermittedForUser } from "./navigation";

/** Avoid querying board scope unless this login explicitly requests an existing board route. */
export async function canReturnToTmsRecon(user: AuthenticatedUser, returnTo?: string | null) {
  if (user.mustChangePassword || !returnTo || !returnTo.startsWith("/recon-board")) return false;
  if (!isRoutePermittedForUser(user, returnTo, true)) return false;
  try {
    const { canReadTmsReconBoard } = await import("@/server/tms-recon/read-service");
    return await canReadTmsReconBoard(user);
  } catch {
    // The optional board must not break sign-in to existing workspaces.
    return false;
  }
}
