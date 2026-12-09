import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createPrismaAuthStore } from "@/server/auth/store";

describe.skipIf(process.env.RETAIL_INTELLIGENCE_DB_PROOF !== "on")("isolated persisted retail manager report", () => {
  it("reopens the exact inventory cycle and costs for its authorized store and rejects the coordinator", async () => {
    const endpoint = new URL(process.env.DATABASE_URL!);
    expect([endpoint.hostname, endpoint.port, endpoint.pathname, endpoint.username]).toEqual(["127.0.0.1", "55496", "/dispatch_retail_browser", "retail_preview"]);
    const [{ prisma }, { getRetailIntelligence }] = await Promise.all([import("@/server/db/client"), import("@/server/retail-dms/intelligence")]);
    const auth = createPrismaAuthStore(prisma);
    const manager = (await auth.findUserByEmail("morgan.manager@local.test"))!;
    const coordinator = (await auth.findUserByEmail("avery.ops@local.test"))!;
    const organizationId = process.env.RETAIL_DMS_ORGANIZATION_ID!;
    const locationId = process.env.RETAIL_DMS_LOCATION_ID!;
    const base = { organizationId, locationId, ownerUserId: manager.id, nextAction: "Review synthetic investment", targetAt: new Date() };
    const number = "SYN-KPI-" + randomUUID();
    const vehicle = await prisma.vehicle.create({ data: { organizationId, vehicleNumber: number } });
    const started = new Date(Date.now() - 50 * 86_400_000);
    const old = await prisma.inventoryUnit.create({ data: { ...base, vehicleId: vehicle.id, inventoryNumber: number + "-old",
      stageStartedAt: started, financialAcquiredAt: started, closedAt: started, stateReason: "Synthetic closed cycle", operatingState: "CLOSED", lifecycleStage: "WHOLESALED_OR_OTHER_DISPOSITION" } });
    const unit = await prisma.inventoryUnit.create({ data: { ...base, vehicleId: vehicle.id, inventoryNumber: number,
      stageStartedAt: started, financialAcquiredAt: started, lifecycleStage: "RECONDITIONING" } });
    await prisma.inventoryUnitCost.create({ data: { organizationId, inventoryUnitId: unit.id, category: "ACQUISITION",
      amountCents: 1050000, currency: "USD", status: "INCURRED", source: "SYNTHETIC_TEST" } });
    await prisma.inventoryMerchandisingPackage.create({ data: { organizationId, inventoryUnitId: unit.id, priceCents: 1499500 } });
    const readCurrent = async () => (await getRetailIntelligence(manager))?.rows.find(row => row.id === unit.id);
    expect(await readCurrent()).toMatchObject({ open: true, ready: false, review: "Review price or wholesale", clocks: null,
      costView: { recordedCostCents: 1050000, projectedGrossCents: 449500 } });
    await prisma.inventoryMerchandisingPackage.update({ where: { inventoryUnitId: unit.id }, data: { priceCents: 1449500 } });
    expect((await readCurrent())?.costView?.projectedGrossCents).toBe(399500);
    expect((await getRetailIntelligence(manager))?.rows.find(row => row.id === old.id)).toMatchObject({open:false, costView:{recordedCostCents:null}});
    expect(await getRetailIntelligence(coordinator)).toBeNull();
  }, 20000);
});
