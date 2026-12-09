import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveUnifiedCrmWorkspace } from "@/server/policies/unified-crm-access";

type PilotEnvironment = {
  RETAIL_DMS_PILOT?: string;
  RETAIL_DMS_ORGANIZATION_ID?: string;
  RETAIL_DMS_LOCATION_ID?: string;
  RETAIL_DMS_USER_IDS?: string;
};

export function resolveRetailDmsPilotScope(
  actor: AuthenticatedUser | null,
  activeOrganizationId: string,
  env: PilotEnvironment
) {
  if (env.RETAIL_DMS_PILOT !== "on" || !actor?.isActive || !resolveUnifiedCrmWorkspace(actor)) return null;

  const organizationId = env.RETAIL_DMS_ORGANIZATION_ID?.trim();
  const locationId = env.RETAIL_DMS_LOCATION_ID?.trim();
  const ids = env.RETAIL_DMS_USER_IDS?.split(",").map((id) => id.trim());
  // Exact account IDs only. An empty or oversized list is invalid for this pilot.
  if (!organizationId || organizationId !== activeOrganizationId || !locationId ||
    !ids?.length || ids.length > 2 || ids.some((id) => !id) ||
    new Set(ids).size !== ids.length || !ids.includes(actor.id)) return null;

  return { organizationId, locationId, userId: actor.id };
}
