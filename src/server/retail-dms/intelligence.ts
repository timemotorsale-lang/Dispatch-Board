import { canOpenAccountingConsole } from "@/lib/accounting-console/access";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { retailReportPermissions } from "./intelligence-access";
import { evaluateAvailableForSale } from "@/server/inventory-retail-completion/domain";
import { isManager } from "@/server/policies/access";
import { getRetailDmsAccess } from "./access";
import { ageReview, businessCalendar, effectiveEventDay, inventoryClocks, projectedFinancials, snapshotValue } from "./intelligence-domain";

export async function getRetailIntelligenceScope(user: AuthenticatedUser) {
  if (!isManager(user)) return null;
  const scope = await getRetailDmsAccess(user);
  if (!scope) return null;
  const { locationId, organizationId } = scope;
  const now = new Date();
  const grants = await createEnterpriseCommandRepository().listCapabilityGrants(user.id, organizationId);
  const access = retailReportPermissions(user, grants, locationId, now);
  const allUnits = access.inventory();
  if (!allUnits && !access.inventory(user.id)) return null;
  return { organizationId, locationId, access, now, allUnits };
}

export async function getRetailIntelligence(user: AuthenticatedUser) {
  const scoped = await getRetailIntelligenceScope(user);
  if (!scoped) return null;
  const { organizationId, locationId, access, now, allUnits } = scoped;
  const withCosts = access.financial() || access.financial(user.id);
  const where = { organizationId, locationId, ...(allUnits ? {} : { ownerUserId: user.id }) };
  const [location, units] = await prisma.$transaction([
    prisma.location.findFirstOrThrow({ where: { id: locationId, organizationId }, select: { name: true, timezone: true } }),
    prisma.inventoryUnit.findMany({
      where,
      orderBy: { inventoryNumber: "asc" },
      select: {
        id: true, ownerUserId: true, inventoryNumber: true, financialAcquiredAt: true, lifecycleStage: true, closedAt: true,
        stateEvents: { where: { organizationId, locationId }, orderBy: { version: "asc" }, select: { version: true, occurredAt: true, fromStage: true, toStage: true } },
        titleReadiness: { where: { organizationId }, orderBy: { version: "desc" }, take: 1, select: { status: true } },
        frontlineWorkflow: { select: { organizationId: true, locationId: true, stage: true, operatingState: true, postReleaseSnapshot: true, events: { where: { organizationId, commandType: "AUTHORIZE_RELEASE" }, orderBy: { version: "asc" }, take: 1, select: { occurredAt: true } } } },
        merchandisingPackage: { select: { organizationId: true, frontlineReady: true, priceCents: true } },
        retailCompletion: { select: {
          id: true, locationId: true, organizationId: true, stage: true, reconciliationSnapshot: true,
          events: { where: { organizationId, commandType: { in: ["AUTHORIZE_SALE", "COMPLETE_DELIVERY", "APPROVE_UNWIND"] } }, orderBy: { version: "asc" },
            select: { id: true, version: true, occurredAt: true, commandType: true, snapshot: true } },
        } },
        ...(withCosts ? { costEntries: { where: { organizationId }, select: { category: true, status: true, currency: true, amountCents: true } } } : {}),
      },
    }),
  ], { isolationLevel: "RepeatableRead" });
  const day = businessCalendar(location.timezone);
  const today = day(now);
  const weekStart = today - (new Date(today * 86400000).getUTCDay() + 6) % 7;
  const rows = units.filter(unit => access.inventory(unit.ownerUserId)).map(unit => {
    const { lifecycleStage: stage } = unit;
    const completion = unit.retailCompletion?.organizationId === organizationId && unit.retailCompletion.locationId === locationId ? unit.retailCompletion : null;
    const frontline = unit.frontlineWorkflow?.organizationId === organizationId && unit.frontlineWorkflow.locationId === locationId ? unit.frontlineWorkflow : null;
    const merchandising = unit.merchandisingPackage?.organizationId === organizationId ? unit.merchandisingPackage : null;
    const title = unit.titleReadiness[0];
    const events = (completion?.events ?? []).map(event => ({
      id: event.id, type: event.commandType, day: effectiveEventDay(event.commandType, event.snapshot, event.occurredAt, day),
    }));
    const latestSale = completion?.events.filter(event => event.commandType !== "COMPLETE_DELIVERY").at(-1);
    const price = latestSale?.commandType === "AUTHORIZE_SALE" ? snapshotValue(latestSale.snapshot, "exactPriceCents") : merchandising?.priceCents;
    const costs = withCosts && access.financial(unit.ownerUserId) ? unit.costEntries : undefined;
    const costView = costs ? projectedFinancials(costs, typeof price === "number" && Number.isSafeInteger(price) ? price : null) : null;
    const approved = latestSale?.commandType === "AUTHORIZE_SALE" ? latestSale : null;
    const reconciliation = completion?.stage === "DELIVERED_RECONCILED" ? completion.reconciliationSnapshot : null;
    const matchedAt = snapshotValue(reconciliation, "reconciledAt");
    const open = !unit.closedAt && !["SOLD", "DELIVERED", "WHOLESALED_OR_OTHER_DISPOSITION"].includes(stage);
    const age = day(unit.closedAt ?? now) - day(unit.financialAcquiredAt);
    const daysOwned = age >= 0 ? age : null;
    return {
      id: unit.id, stock: unit.inventoryNumber, stage, open, daysOwned, review: ageReview(daysOwned),
      costView, approvalVersion: approved?.version,
      approvedPrice: approved && costs && typeof price === "number" ? price : null,
      firstFrontlineApproval: frontline?.events[0]?.occurredAt.toISOString(),
      matchedAt: typeof matchedAt === "string" && snapshotValue(reconciliation, "status") === "MATCHED" ? matchedAt : null,
      acquiredDay: day(unit.financialAcquiredAt), events, completionId: completion?.id,
      ready: open && stage === "FRONTLINE_READY" && evaluateAvailableForSale({ frontline, merchandising, title }).eligible,
      titleHold: !!title && ["BLOCKED", "EXPIRED", "INCOMPLETE"].includes(title.status),
      pendingApproval: completion?.stage === "SALE_AUTHORIZATION",
      awaitingDelivery: stage === "SOLD", reconciling: completion?.stage === "RECONCILIATION_HOLD",
      clocks: inventoryClocks(unit.stateEvents, stage, unit.closedAt ?? now, day),
    };
  });
  return { rows, canOpenAccounting: canOpenAccountingConsole(user), location: location.name, timezone: location.timezone, refreshedAt: now.toISOString(), today, weekStart, withCosts };
}
