import { describe, expect, it } from "vitest";
import { matchCashDelivery } from "@/server/retail-dms/cash-custody-history";

const before = "2026-09-01T16:00:00Z", after = "2026-11-02T16:00:00Z";
const event = (commandType: string, snapshot: object, actorUserId = "Eli") => ({ commandType, snapshot, actorUserId, actorUser: { name: actorUserId } });
const approve = (dealReference: string, customerReference: string) => event("AUTHORIZE_SALE", { approved: true, requesterUserId: "Requestor", approverUserId: "Eli", dealReference, customerReference });
const handoff = (occurredAt: string) => event("COMPLETE_DELIVERY", { actorUserId: "Eli", occurredAt, evidenceObjectIds: ["signed-handoff"] });
const request = event("REQUEST_UNWIND", {}), unwind = event("APPROVE_UNWIND", {});
describe("cash custody history", () => {
  it("preserves prior delivery when the sale is unwound and the same unit goes to a new buyer", () => {
    const first = [request, handoff(before), approve("first", "one")];
    expect(matchCashDelivery(first, "first", "one")).toEqual({ occurredAt: before, actorName: "Eli", unwind: "requested" });
    const second = [handoff(after), approve("second", "two"), unwind, ...first];
    expect(matchCashDelivery(second, "first", "one")).toEqual({ occurredAt: before, actorName: "Eli", unwind: "approved" });
    expect(matchCashDelivery(second, "second", "two")).toEqual({ occurredAt: after, actorName: "Eli", unwind: null });
    expect(matchCashDelivery(second, "first", "two")).toBeNull();
    expect(matchCashDelivery(second.slice(1), "second", "two")).toBeNull();
  });
});
