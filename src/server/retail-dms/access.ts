import { cache } from "react";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { dealOrganization } from "@/server/deal-continuity/identities";
import { resolveRetailDmsPilotScope } from "./pilot-policy";

export const getRetailDmsAccess = cache(async (actor: AuthenticatedUser) => {
  if (process.env.RETAIL_DMS_PILOT !== "on") return null;
  const scope = resolveRetailDmsPilotScope(actor, dealOrganization(), {
    RETAIL_DMS_PILOT: process.env.RETAIL_DMS_PILOT,
    RETAIL_DMS_ORGANIZATION_ID: process.env.RETAIL_DMS_ORGANIZATION_ID,
    RETAIL_DMS_LOCATION_ID: process.env.RETAIL_DMS_LOCATION_ID,
    RETAIL_DMS_USER_IDS: process.env.RETAIL_DMS_USER_IDS
  });
  if (!scope) return null;

  // Membership starts and ends on business dates, not at midnight UTC.
  const today = new Date(new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date()) + "T00:00:00.000Z");
  try {
    const membership = await prisma.userLocationAccess.findFirst({
      where: {
        userId: scope.userId,
        locationId: scope.locationId,
        location: { organizationId: scope.organizationId },
        validFrom: { lte: today },
        OR: [{ validTo: null }, { validTo: { gte: today } }]
      },
      select: { locationId: true }
    });
    return membership ? scope : null;
  } catch {
    // Pilot access fails closed without breaking unrelated pages in the shared shell.
    console.warn("Retail DMS pilot membership could not be verified.");
    return null;
  }
});
