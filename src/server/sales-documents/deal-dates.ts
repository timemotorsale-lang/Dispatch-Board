import type { Prisma } from "@prisma/client";
import { chicagoDate } from "@/lib/deal-dashboard";
import { correctedDealDate, originalSoldBusinessDate } from "@/lib/deal-date-corrections";
import { record } from "@/lib/deal-dashboard-enterprise";

export async function readDealDates(db: Prisma.TransactionClient, organizationId: string, history: unknown, jacket: { packetId: string; versions: { disposition: string; finalizedAt: Date }[] } | null) {
  const delivery = jacket ? await db.documentLibraryAuditEvent.findFirst({
    where: { organizationId, packetId: jacket.packetId, action: "DEAL_MILESTONE_RECORDED", metadata: { path: ["dimension"], equals: "DELIVERY" } },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    select: { metadata: true, occurredAt: true },
  }) : null;
  return {
    sold: correctedDealDate(history, "SOLD") ?? originalSoldBusinessDate(history, jacket?.versions.find(version => version.disposition === "CLOSED")?.finalizedAt),
    delivery: delivery && record(delivery.metadata).state === "VERIFIED"
      ? correctedDealDate(history, "DELIVERY") ?? chicagoDate(delivery.occurredAt) : null,
  };
}
