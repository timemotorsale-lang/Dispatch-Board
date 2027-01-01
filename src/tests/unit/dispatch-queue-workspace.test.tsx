import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ShopExecutionWorkspace } from "@/features/inventory/shop-execution-workspace";
import { dispatchQueue } from "@/lib/dispatch-queue";
type Model = React.ComponentProps<typeof ShopExecutionWorkspace>["initial"];

const technician = { id: "tech", name: "Walter Mechanic", roles: ["Mechanic"] };
const baseJob = {
  id: "new", jobNumber: "JOB-NEW", description: "Brake repair", plannedCorrection: "Replace pads", status: "READY_FOR_REPAIR",
  dispatches: [], laborClocks: [], repairOrder: {
    id: "ro-new", repairOrderNumber: "RO-NEW", locationId: "site", location: { id: "site", name: "Minneapolis" },
    ownerUser: technician, assignedTechnician: technician, customer: null, inventoryUnit: null,
    vehicle: { year: 2020, make: "Toyota", model: "Camry", vehicleNumber: "VEH-NEW" },
    serviceVisit: { concernSummary: "Brake repair", promisedAt: null },
  },
};
const model: Model = { jobs: [baseJob], users: [technician], resources: [{ id: "staff", name: "Walter", code: "W", locationId: "site", userId: "tech", resourceType: { kind: "STAFF", name: "Technician" } }] };
const occupied = (position: "CURRENT" | "NEXT") => ({ id: position, jobNumber: "JOB-" + position, description: "Existing repair", dispatches: [{ id: position, technicianUserId: "tech", position, status: position === "CURRENT" ? "ACTIVE" : "STAGED", scheduledEndAt: "2026-12-30T20:00:00Z" }] });
describe("embedded assignment workload", () => {
  it("shows other authorized repair work and stages the next job", () => {
    const html = renderToStaticMarkup(<ShopExecutionWorkspace initial={{ ...model, queueAssignments: dispatchQueue([occupied("CURRENT")]) }} initialRepairOrderId="ro-new" reviewOrderId="ro-new" />);
    expect(html).toContain("JOB-CURRENT");
    expect(html).toContain("Stage next job");
    expect(html).not.toContain("Choose the vehicle first");
    expect(html).toContain('value="CURRENT" disabled=""');
  });
  it("shows a specific blocker and disables booking when both slots are taken", () => {
    const html = renderToStaticMarkup(<ShopExecutionWorkspace initial={{ ...model, queueAssignments: dispatchQueue([occupied("CURRENT"), occupied("NEXT")]) }} initialRepairOrderId="ro-new" reviewOrderId="ro-new" />);
    expect(html).toContain("Both positions are occupied");
    expect(html).toContain("JOB-NEXT");
    expect(html).toContain('disabled="" aria-describedby="booking-workload-required">Book work');
  });
});
