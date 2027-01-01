import { describe, expect, it } from "vitest";
import { dispatchQueue, technicianQueue } from "@/lib/dispatch-queue";

const slot = (position: string, status: string, technicianUserId = "walter") =>
  ({ id: position + status, technicianUserId, position, status, scheduledEndAt: "2026-12-30T18:00:00Z" });
const job = (id: string, dispatches: ReturnType<typeof slot>[]) => ({ id, jobNumber: id, description: id, dispatches });

describe("dispatch queue recommendation", () => {
  it("defaults to current if no assignment occupies the queue", () => {
    expect(technicianQueue([], "walter", "new").position).toBe("CURRENT");
  });
  it("stages next when another repair occupies current", () => {
    const queue = dispatchQueue([job("existing", [slot("CURRENT", "ACTIVE")])]);
    const result = technicianQueue(queue, "walter", "new", "CURRENT");
    expect(result.position).toBe("NEXT");
    expect(result.available).toEqual(["NEXT"]);
    expect(result.current?.job.id).toBe("existing");
  });
  it("blocks when current and next are occupied", () => {
    const queue = dispatchQueue([job("one", [slot("CURRENT", "ACTIVE")]), job("two", [slot("NEXT", "STAGED")])]);
    expect(technicianQueue(queue, "walter", "new").position).toBeUndefined();
    expect(technicianQueue(queue, "another", "new").position).toBe("CURRENT");
  });
  it("does not block rebooking the same current job or move a staged job silently", () => {
    const queue = dispatchQueue([job("one", [slot("CURRENT", "ACTIVE")]), job("two", [slot("NEXT", "STAGED")])]);
    expect(technicianQueue(queue, "walter", "one").position).toBe("CURRENT");
    expect(technicianQueue(queue, "walter", "two").position).toBe("NEXT");
    expect(technicianQueue(dispatchQueue([job("two", [slot("NEXT", "STAGED")])]), "walter", "two").position).toBe("NEXT");
  });
  it("excludes historical and mismatched assignments", () => {
    const queue = dispatchQueue([job("closed", [slot("CURRENT", "COMPLETED"), slot("NEXT", "REASSIGNED"), slot("NEXT", "ACTIVE")])]);
    expect(queue).toEqual([]);
  });
});
