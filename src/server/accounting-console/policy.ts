import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { dealOrganization } from "@/server/deal-continuity/identities";
import { accountingPermissions } from "@/lib/accounting-console/access";

import { AccountingError } from "./error";
export { AccountingError } from "./error";

export async function requireAccountingAccess(user: AuthenticatedUser | null) {
  if (!user?.isActive) throw new AccountingError("Sign in to open Accounting Console.", 401);
  const permissions = accountingPermissions(user);
  if (!permissions.canWork) throw new AccountingError("Accounting access has not been assigned to your account.", 403);

  // The application currently serves one organization per installation. Never select the scope from request data.
  const organizationId = dealOrganization();
  if (!permissions.canManage) {
    const today = new Date(new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date()) + "T00:00:00.000Z");
    const membership = await prisma.userLocationAccess.findFirst({
      where: { userId: user.id, location: { organizationId }, validFrom: { lte: today }, OR: [{ validTo: null }, { validTo: { gte: today } }] },
      select: { locationId: true }
    });
    if (!membership) throw new AccountingError("Accounting access requires an active location assignment for this organization.", 403);
  }
  return { organizationId, user, ...permissions };
}
export type AccountingAccess = Awaited<ReturnType<typeof requireAccountingAccess>>;
