import { RETAIL_DMS_DESTINATIONS, type RetailDirectoryTool } from "@/features/retail-dms/routes";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { canWorkInsuranceClaims } from "@/server/claims-workspace/service";

// The existing Claims Desk repository is bound to the initial organization.
// Do not offer a link from a different Retail organization or an unauthorized role.
export function retailClaimsTool(user: AuthenticatedUser, organizationId: string): RetailDirectoryTool | null {
  if (organizationId !== INITIAL_ORGANIZATION.id || !canWorkInsuranceClaims(user)) return null;
  return {
    title: "Insurance claims",
    href: RETAIL_DMS_DESTINATIONS.claims,
    keywords: ["claims desk", "claim workflow", "adjuster", "carrier", "accident", "collision", "damage", "insurance repair", "third party repair"],
  };
}
