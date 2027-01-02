import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createVehicleDiscoveryRepository } from "@/server/vehicle-discovery/repository";
import { createUnifiedCrmGlobalSearchRepository } from "@/server/repositories/unified-crm-global-search-repository";

describe("board-wide search repository", () => {
  it("filters year, make, model and VIN together before ranking; preserves organization", async () => {
    const vehicle = { id: "veh", vehicleNumber: "VEH-1", year: 2019, make: "Honda", model: "Pilot", vin: "5FNYF6H59KB012345", stockNumber: "STOCK-1", status: "ACTIVE" };
    const findMany = vi.fn(async () => [vehicle]);
    const orderFind = vi.fn(async () => [{ id: "ro", repairOrderNumber: "RO-1", stage: "DIAGNOSIS", vehicle }]);
    const database = { vehicle: { findMany }, repairOrder: { findMany: orderFind } } as unknown as PrismaClient;
    const found = await createVehicleDiscoveryRepository(database).search("org", "2019 Honda Pilot 5FNYF6H59KB012345", ["VEHICLE", "REPAIR_ORDER"], 20, false);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      organizationId: "org", mergedIntoVehicleId: null,
      AND: expect.arrayContaining([expect.objectContaining({ OR: expect.arrayContaining([{ year: 2019 }]) })])
    }) }));
    expect(orderFind).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org", AND: expect.any(Array) }) }));
    expect(found.results.map(item => item.id)).toEqual(expect.arrayContaining(["veh", "ro"]));
    expect(found.results.find(item => item.id === "ro")?.matchedFields).toContain("vin");
  });

  it("binds CRM token patterns and retains owner and organization predicates", async () => {
    const queryRaw = vi.fn<(query: Prisma.Sql) => Promise<never[]>>(async () => []);
    const database = { $queryRaw: queryRaw } as unknown as PrismaClient;
    await createUnifiedCrmGlobalSearchRepository(database).search({ q: "Pilot 2019 %_", limit: 25, organizationId: "org", recordScope: { kind: "OWNER", ownerUserId: "owner" }, viewerUserId: "owner" });
    const query = queryRaw.mock.calls[0][0];
    expect(query.sql).toContain('c."organizationId"');
    expect(query.sql).toContain('c."ownerUserId"');
    expect(query.sql).toContain('v.year::text');
    expect(query.sql).toContain("regexp_replace");
    expect(query.values).toEqual(expect.arrayContaining(["org", "owner", "%Pilot%", "%2019%", "%!%!_%"]));
  });
});
