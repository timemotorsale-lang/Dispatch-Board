import type { Prisma } from "@prisma/client";
import { MoneyError, text } from "@/lib/money-resources";
import type { AuthenticatedUser } from "@/server/auth/store";
import { evaluateVehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";

export const paidPurchaseStatuses = ["ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED"] as const;
export function canRecordPartsExpense(status: string, issuedAt: Date | null) {
  return !!issuedAt && (paidPurchaseStatuses as readonly string[]).includes(status);
}

/** Resolve the real purchase, not editable quote/URL values. No supplier or accounting mutation. */
export async function resolvePartsExpense(database: Prisma.TransactionClient, access: { actor: AuthenticatedUser; organizationId: string; manager: boolean }, rawId: unknown) {
  const id = text(rawId, 128);
  const po = await database.partPurchaseOrder.findFirst({ where: { id, organizationId: access.organizationId },
    select: { id: true, locationId: true, purchaseOrderNumber: true, status: true, issuedAt: true, orderedTotalCents: true,
      vendor: { select: { name: true } }, requisition: { select: { demand: { select: { part: { select: { description: true, partNumber: true } }, repairOrder: { select: { id: true, vehicleId: true, locationId: true, repairOrderNumber: true } } } } } },
      moneyEntries: { where: { kind: "EXPENSE", approvalStatus: { not: "SUPERSEDED" } }, select: { employeeId: true, businessDate: true }, take: 1 } } });
  const order = po?.requisition?.demand.repairOrder;
  if (!po || !order) throw new MoneyError("This parts purchase is not available.", 404);
  const grants = await database.vehicleCapabilityGrant.findMany({ where: { userId: access.actor.id, organizationId: access.organizationId }, select: { capability: true, constraints: true, effect: true, locationId: true, validFrom: true, validTo: true } });
  for (const capability of ["PARTS_VIEW", "REPAIR_ORDER_VIEW"] as const) {
    if (![null, order.locationId, po.locationId].every(locationId => evaluateVehicleCapability({ actor: access.actor, capability, grants, locationId }).allowed)) throw new MoneyError("This parts purchase is not available for your role or location.", 404);
  }
  const recorded = po.moneyEntries[0];
  if (!recorded && !canRecordPartsExpense(po.status, po.issuedAt)) throw new MoneyError("Record the actual purchase before adding an expense. Unissued or cancelled orders are not expenses.", 409);
  const part = po.requisition!.demand.part;
  return { id: po.id, number: po.purchaseOrderNumber, merchant: po.vendor.name, amountCents: po.orderedTotalCents,
    purpose: `Parts purchase: ${part.description}${part.partNumber ? ` (${part.partNumber})` : ""} · ${po.purchaseOrderNumber}`.slice(0, 1000),
    repairOrderId: order.id, repairOrderNumber: order.repairOrderNumber, vehicleId: order.vehicleId,
    recorded: !!recorded, reportDate: recorded && (access.manager || recorded.employeeId === access.actor.id) ? recorded.businessDate : null };
}
export type PartsExpenseSource = Awaited<ReturnType<typeof resolvePartsExpense>>;
