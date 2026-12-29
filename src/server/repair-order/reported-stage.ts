import type { Prisma } from "@prisma/client";
import { isReportedStage, type ReportedStage } from "@/lib/repair-vehicle-identity";

export const REPORT_STAGE_COMMAND = "REPORT_REPAIR_ORDER_STAGE";
type StageBasis = { id: string; organizationId: string; locationId: string; stage: string; nextAction: string; stageStartedAt: Date; closedAt: Date | null; operatingState: string };
export function stageBasis(order: StageBasis) {
  return { stage: order.stage, nextAction: order.nextAction, stageStartedAt: order.stageStartedAt.toISOString(), locationId: order.locationId };
}

/** A staff report is a queue projection only, never authority to perform a workflow action. */
export function activeReportedStage(order: StageBasis, snapshot: unknown): ReportedStage | null {
  if (order.closedAt || order.operatingState === "CLOSED" || ["CLOSED", "CANCELLED", "HANDOFF"].includes(order.stage)) return null;
  if (!snapshot || typeof snapshot !== "object" || !("reportedStage" in snapshot) || !isReportedStage(snapshot.reportedStage) || !("basis" in snapshot)) return null;
  const basis = snapshot.basis;
  if (!basis || typeof basis !== "object") return null;
  const current = stageBasis(order);
  return Object.entries(current).every(([key, value]) => Object.hasOwn(basis, key) && (basis as Record<string, unknown>)[key] === value) ? snapshot.reportedStage : null;
}

export async function readReportedStages(database: Prisma.TransactionClient, orders: StageBasis[]) {
  const result = new Map<string, ReportedStage>();
  if (!orders.length) return result;
  // The list and detail callers have already authorized these exact orders. Scope to their organization and IDs.
  const organizations = [...new Set(orders.map(order => order.organizationId))];
  const receipts = await database.enterpriseCommandLedger.findMany({
    where: { organizationId: { in: organizations }, subjectType: "REPAIR_ORDER", domain: "SHOP_OPERATIONS", commandType: REPORT_STAGE_COMMAND, status: "SUCCEEDED", subjectId: { in: orders.map(order => order.id) } },
    orderBy: [{ resultingVersion: "desc" }, { id: "desc" }], distinct: ["subjectId"],
    select: { subjectId: true, organizationId: true, resultSnapshot: true },
  });
  const byId = new Map(receipts.map(receipt => [receipt.subjectId, receipt]));
  for (const order of orders) {
    const receipt = byId.get(order.id);
    const stage = receipt?.organizationId === order.organizationId ? activeReportedStage(order, receipt.resultSnapshot) : null;
    if (stage) result.set(order.id, stage);
  }
  return result;
}
