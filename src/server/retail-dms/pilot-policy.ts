import type { AuthenticatedUser } from "@/server/auth/store";
import { getPermittedWorkspaces } from "@/server/auth/navigation";
import { resolveUnifiedCrmWorkspace } from "@/server/policies/unified-crm-access";

type PilotEnvironment = {
  RETAIL_DMS_PILOT?: string;
  RETAIL_DMS_ORGANIZATION_ID?: string;
  RETAIL_DMS_LOCATION_ID?: string;
  RETAIL_DMS_USER_IDS?: string;
  RETAIL_DMS_SHARED_CASH_USER_IDS?: string;
};

function parseIds(value: string | undefined, max: number) {
  const ids = value?.split(",").map(id => id.trim());
  return ids?.length && ids.length <= max && ids.every(id => id && id !== "*") &&
    new Set(ids).size === ids.length ? ids : null;
}

export function resolveRetailSharedCashParticipants(env: PilotEnvironment) {
  const pilot = parseIds(env.RETAIL_DMS_USER_IDS, 3);
  const pair = parseIds(env.RETAIL_DMS_SHARED_CASH_USER_IDS ?? env.RETAIL_DMS_USER_IDS, 2);
  return pilot && pair?.length === 2 && pair.every(id => pilot.includes(id)) ? pair : null;
}

export function resolveRetailDmsPilotScope(
  actor: AuthenticatedUser | null,
  activeOrganizationId: string,
  env: PilotEnvironment
) {
  if (env.RETAIL_DMS_PILOT !== "on" || !actor?.isActive) return null;
  if (!resolveUnifiedCrmWorkspace(actor) && !getPermittedWorkspaces(actor).some(({ key }) => key === "INVENTORY")) return null;

  const organizationId = env.RETAIL_DMS_ORGANIZATION_ID?.trim();
  const locationId = env.RETAIL_DMS_LOCATION_ID?.trim();
  const ids = parseIds(env.RETAIL_DMS_USER_IDS, 3);
  if (!organizationId || organizationId !== activeOrganizationId || !locationId || !ids?.includes(actor.id)) return null;

  return { organizationId, locationId, userId: actor.id };
}
