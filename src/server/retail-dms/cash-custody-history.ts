import { record } from "@/lib/deal-dashboard-enterprise";

type CustodyEvent = {
  commandType: string;
  actorUserId: string;
  actorUser: { name: string };
  snapshot: unknown;
};

// Events are ordered by persisted version, newest first. An authorization bounds
// a sale cycle. Its delivery remains historical evidence through a later unwind.
export function matchCashDelivery(events: CustodyEvent[], draftId: string, customerId: string) {
  let handoff: { occurredAt: string; actorName: string } | null = null;
  let unwind: "requested" | "approved" | null = null;
  for (const event of events) {
    if (event.commandType === "APPROVE_UNWIND") unwind = "approved";
    if (event.commandType === "REQUEST_UNWIND" && !unwind) unwind = "requested";
    const snapshot = record(event.snapshot);
    if (event.commandType === "COMPLETE_DELIVERY" && snapshot.actorUserId === event.actorUserId &&
        typeof snapshot.occurredAt === "string" && Number.isFinite(Date.parse(snapshot.occurredAt)) &&
        Array.isArray(snapshot.evidenceObjectIds) && snapshot.evidenceObjectIds.some(item => typeof item === "string" && item.trim())) {
      handoff = { occurredAt: snapshot.occurredAt, actorName: event.actorUser.name };
    }
    if (event.commandType !== "AUTHORIZE_SALE") continue;
    if (handoff && snapshot.approved === true && snapshot.dealReference === draftId && snapshot.customerReference === customerId &&
        snapshot.approverUserId === event.actorUserId && typeof snapshot.requesterUserId === "string" &&
        snapshot.requesterUserId && snapshot.requesterUserId !== event.actorUserId) return { ...handoff, unwind };
    handoff = null;
    unwind = null;
  }
  return null;
}
