import { describe, expect, it } from "vitest";
import { recordedAssignment, recordedAssignmentLabel } from "@/features/collections/domain/assignment-history";

describe("historical assignment evidence", () => {
  it("distinguishes an explicit unassignment from incomplete legacy payloads", () => {
    expect(recordedAssignment({ assignedCollectorUserId: null })).toBeNull();
    expect(recordedAssignment({ assignedCollectorUserId: "collector-1" })).toBe("collector-1");
    for (const value of [null, {}, [], { assignedCollectorUserId: 42 }, { assignedCollectorUserId: " " }]) expect(recordedAssignment(value)).toBeUndefined();
  });
  it("never shows raw identifiers for unknown staff or confuses missing evidence with no owner", () => {
    const names = new Map([["c1", "Collector One"]]);
    expect(recordedAssignmentLabel("c1", names)).toBe("Collector One");
    expect(recordedAssignmentLabel("c2", names)).toBe("Former / unknown staff");
    expect(recordedAssignmentLabel(null, names)).toBe("Unassigned");
    expect(recordedAssignmentLabel(undefined, names)).toBe("Missing audit evidence");
  });
});
