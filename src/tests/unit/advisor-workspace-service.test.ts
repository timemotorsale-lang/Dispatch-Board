import { describe, expect, it, vi } from "vitest";

import type { AuthenticatedUser } from "@/server/auth/store";
import { buildWorkbookSearchHistory, getServiceAdvisorWorkspace } from "@/server/advisor-workspace/service";
import { prisma } from "@/server/db/client";

const actor: AuthenticatedUser = {
  id: "advisor-1",
  name: "Alex Carter",
  email: "alex@test.local",
  isActive: true,
  roles: ["Service Advisor"],
  duties: { direct: [], roleDefaults: [], all: [] }
};

vi.mock("@/server/repair-order/service", () => ({
  getRepairOrderCreateOptions: vi.fn(async () => ({
    appointments: [],
    customers: []
  })),
  listRepairOrders: vi.fn(async () => ({
    total: 1,
    items: [
      {
        id: "ro-1",
        repairOrderNumber: "RO-1",
        stage: null,
        operatingState: null,
        nextAction: null,
        targetAt: null,
        age: { overdue: false, openAgeHours: 1, stageAgeHours: 1, targetVarianceHours: 0 },
        advisorUpdates: [
          {
            id: "update-1",
            contactChannel: "PHONE",
            contactDirection: "OUTBOUND",
            contactOutcome: null,
            customerVisibleSummary: null,
            internalNotes: null,
            exceptionCodes: null,
            nextContactAt: null,
            occurredAt: new Date("2026-08-10T12:00:00.000Z"),
            statusCode: "RECORDED",
            version: 1,
            authorUser: null
          }
        ],
        customer: null,
        inventoryUnit: { inventoryNumber: "333586" },
        location: null,
        ownerUser: null,
        partDemands: [],
        vehicle: null,
        vendorWorks: []
      }
    ]
  }))
}));

vi.mock("@/server/services/workday-workbook", () => ({
  currentWorkdayBoardDate: vi.fn(() => "2026-08-10"),
  getCooWorkbook: vi.fn(async () => ({ id: "coo-workbook-1" })),
  getStaffWorkbook: vi.fn(async () => ({ id: "staff-workbook-1" })),
  getStaffWorkbookSummaries: vi.fn(async () => [])
}));

vi.mock("@/server/db/client", () => ({
  prisma: {
    appointment: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => [])
    },
    customer: { count: vi.fn(async () => 0) },
    staffDay: { findFirst: vi.fn(async () => null) },
    task: { findMany: vi.fn(async () => []) },
    workdayChecklistItem: { findMany: vi.fn(async () => []) },
    workdayDailyFocusItem: { findMany: vi.fn(async () => []) },
    workdayQuickUpdate: { findMany: vi.fn(async () => []) },
    workdayReportSeed: { findMany: vi.fn(async () => []) }
  }
}));

describe("getServiceAdvisorWorkspace", () => {
  it("does not crash when legacy repair-order fields are incomplete", async () => {
    const result = await getServiceAdvisorWorkspace(actor);

    expect(result.counts.activeRepairOrders).toBe(1);
    expect(result.actionQueue[0]).toMatchObject({
      customerName: "333586",
      nextAction: "Next action not recorded",
      operatingState: "UNKNOWN",
      stage: "UNKNOWN",
      vehicleLabel: "333586"
    });
    expect(result.inbox[0]).toMatchObject({
      authorName: "Unknown staff",
      preview: "Customer communication recorded.",
      subject: "Repair order update"
    });
  });

  it("returns tasks where the staff member is a collaborator", async () => {
    vi.mocked(prisma.task.findMany).mockImplementation((args) => Promise.resolve((() => {
      const where = args?.where as { collaborators?: unknown } | undefined;
      if (!where?.collaborators) return [];
      return [
        {
          assignedUser: { id: "ancilla-1", name: "Ancilla" },
          boardDay: { date: new Date("2026-09-08T00:00:00.000Z") },
          capacityRequested: null,
          checklistItems: [{ label: "Confirm delivery window" }],
          collaborators: [{ capacityRequested: "Support", collaborationScope: "Help coordinate the sold vehicle delivery." }],
          comments: [{ body: "Customer asked for a same-day update." }],
          customerReference: "Customer: Hassan",
          description: "Coordinate handoff and make sure delivery is complete.",
          dueAt: new Date("2026-09-08T21:00:00.000Z"),
          id: "task-deliver-sold-vehicles",
          priority: "HIGH",
          status: "IN_PROGRESS",
          title: "Deliver sold vehicles",
          vehicleReference: "2019 Hyundai Tucson White",
          workflowArea: "SALES"
        }
      ] as never;
    })()) as never);

    const result = await getServiceAdvisorWorkspace(actor);

    expect(result.collaboratingTasks).toHaveLength(1);
    expect(result.collaboratingTasks[0]).toMatchObject({
      action: "Work task",
      assignedUserName: "Ancilla",
      href: "/tasks/task-deliver-sold-vehicles",
      id: "task-deliver-sold-vehicles",
      title: "Deliver sold vehicles"
    });
    expect(result.collaboratingTasks[0].searchText).toContain("deliver sold vehicles");
    expect(result.collaboratingTasks[0].searchText).toContain("hassan");
  });
});


describe("historical workbook payment search", () => {
  const receipt = {
    id: "old-receipt", title: "Money received - $1,250.00 - Sample Customer",
    detail: "Received from: Sample Customer\nPayment method: Cash", status: "INCLUDED", reviewNote: "", sourceHref: null,
    workbook: { boardDay: { date: new Date("2025-01-01T00:00:00Z") }, scope: "STAFF", user: { id: actor.id, name: actor.name } }
  };
  it("queries before limits without a 45-day restriction and retains staff scope", async () => {
    vi.mocked(prisma.workdayReportSeed.findMany).mockImplementation(args => Promise.resolve(args?.where?.title ? [receipt] : []) as never);
    const results = await buildWorkbookSearchHistory(actor, "2026-08-10", "customer sample payments");
    expect(results.find(item => item.id === "history-seed-old-receipt")).toMatchObject({
      kind: "Workbook receipt", readOnly: true,
      href: "/vehicles/coo-workbook/report-seeds?date=2025-01-01&workbookScope=MY#report-seed-old-receipt"
    });
    const args = vi.mocked(prisma.workdayReportSeed.findMany).mock.calls.at(-1)?.[0];
    expect(args?.where?.workbook).toEqual({ userId: actor.id });
    expect(args?.take).toEqual(31);
    expect(args?.skip).toEqual(0);
    await buildWorkbookSearchHistory(actor, "2026-08-10", "payments", 2);
    expect(vi.mocked(prisma.workdayReportSeed.findMany).mock.calls.at(-1)?.[0]?.skip).toEqual(60);
    expect(args?.where?.AND).toHaveLength(3);
    expect(JSON.stringify(args?.where?.AND)).toContain("sample");
  });
  it("keeps other staff receipts read-only in a manager search", async () => {
    vi.mocked(prisma.workdayReportSeed.findMany).mockImplementation(args => Promise.resolve(args?.where?.title ? [receipt] : []) as never);
    const manager = { ...actor, id: "manager", roles: ["General Manager"] };
    const results = await buildWorkbookSearchHistory(manager, "2026-08-10", "sample");
    expect(results.find(item => item.id === "history-seed-old-receipt")).toMatchObject({
      readOnly: true, action: "Review staff report",
      href: "/vehicles/coo-workbook/drafts?date=2025-01-01&workbookScope=COO"
    });
  });
});
