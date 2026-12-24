import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { normalizeDealershipSearch, searchDealership } from "@/server/manager-workspace/dealership-search";

const sources = vi.hoisted(() => ({
  repairs: vi.fn(), vehicles: vi.fn(), customers: vi.fn(), tasks: vi.fn(), crmAccess: vi.fn(),
}));
vi.mock("@/server/crm-next/access", () => ({ resolveCrmNextAccess: sources.crmAccess }));
vi.mock("@/server/repair-order/history", () => ({ searchRepairHistory: sources.repairs }));
vi.mock("@/server/vehicle-registry/service", () => ({ listVehicleRegistry: sources.vehicles }));
vi.mock("@/server/services/unified-crm-customer-read-service", () => ({ getUnifiedCrmCustomerList: sources.customers }));
vi.mock("@/server/services/task-search", () => ({ searchTasks: sources.tasks }));

const actor: AuthenticatedUser = { id: "manager", name: "Manager", email: "manager@local.test", isActive: true, roles: ["General Manager"], duties: { direct: [], roleDefaults: [], all: [] } };

function setup() {
  vi.clearAllMocks();
  sources.crmAccess.mockReturnValue({ allowed: false });
  sources.vehicles.mockResolvedValue({ items: [], total: 0 });
  sources.repairs.mockResolvedValue({ items: [{
    id: "ro-1", number: "RO-100", vehicle: "2019 Honda Pilot", customer: "Synthetic customer", title: "Inspection", status: "CLOSED", href: "/vehicles/repair-workbench?repairOrderId=ro-1",
  }], hasMore: false });
  sources.customers.mockResolvedValue({ items: [], page: { hasMore: false } });
  sources.tasks.mockResolvedValue([]);
}

describe("management dealership search", () => {
  it("finds a saved closed RO even when vehicle registry returns zero", async () => {
    setup();
    const result = await searchDealership(actor, "  2019   Honda Pilot ");
    expect(sources.repairs).toHaveBeenCalledWith(actor, { query: "2019 Honda Pilot", pageSize: 10, state: "ALL" });
    expect(result[0]).toMatchObject({ id: "repairs", records: [{ title: "RO-100 · 2019 Honda Pilot", status: "CLOSED", href: "/vehicles/repair-workbench?repairOrderId=ro-1" }], unavailable: false });
    expect(result[1]).toMatchObject({ id: "vehicles", records: [], unavailable: false });
  });
  it("reports source failures separately while preserving results from other sources", async () => {
    setup();
    sources.repairs.mockRejectedValue(new Error("Vehicle capability required"));
    sources.tasks.mockResolvedValue([{ id: "task-1", title: "2019 Honda Pilot", assignedUserName: "Manager", matchedOn: "Vehicle", status: "IN_PROGRESS" }]);
    const result = await searchDealership(actor, "Pilot");
    expect(result[0]).toMatchObject({ records: [], unavailable: true });
    expect(result[3]).toMatchObject({ records: [{ href: "/tasks/task-1" }], unavailable: false });
  });
  it("uses CRM Next's authorized live reader only while enabled", async () => {
    setup();
    sources.crmAccess.mockReturnValue({ allowed: true });
    sources.customers.mockResolvedValue({ items: [{ id: "customer-1", displayName: "Synthetic customer", customerNumber: "C-100", status: "active", sourceHref: "/customers/customer-1" }], page: { hasMore: true } });
    const groups = await searchDealership(actor, "Synthetic customer");
    expect(sources.customers).toHaveBeenCalledWith(actor, { q: "Synthetic customer", limit: 10, status: "all" }, { readMode: "REVIEW" });
    expect(groups[2]).toMatchObject({ records: [{ title: "Synthetic customer", href: expect.stringContaining("customer-1") }], hasMore: true });
    sources.crmAccess.mockReturnValue({ allowed: false });
    await searchDealership(actor, "Synthetic customer");
    expect(sources.customers).toHaveBeenLastCalledWith(actor, { q: "Synthetic customer", limit: 10, status: "all" }, {});
  });
  it("uses existing scoped readers and does not query on an empty or oversized input", async () => {
    setup();
    expect(normalizeDealershipSearch("   ")).toBe("");
    expect(await searchDealership(actor, "")).toEqual([]);
    expect(await searchDealership(actor, "x")).toEqual([]);
    expect(await searchDealership(actor, "x".repeat(101))).toEqual([]);
    expect(sources.repairs).not.toHaveBeenCalled();
    await expect(searchDealership({ ...actor, roles: ["Mechanic"] }, "Pilot")).rejects.toThrow("Management access required");
    expect(sources.vehicles).not.toHaveBeenCalled();
  });
});
