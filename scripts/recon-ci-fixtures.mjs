/* Native CI only: never seed a developer/production database from this helper. */
import { PrismaClient } from "@prisma/client";

const target = new URL(process.env.DATABASE_URL ?? "invalid:");
const schemas = new Set([
  "dispatch_board_e2e_tms_recon_m3fresh",
  "dispatch_board_e2e_tms_recon_m2visual",
  "dispatch_board_e2e_tms_recon_off",
]);
if (process.env.GITHUB_ACTIONS !== "true" || process.platform !== "linux" ||
    target.protocol !== "postgresql:" || target.hostname !== "127.0.0.1" ||
    target.port !== "55617" || target.pathname !== "/tms_recon_test" ||
    target.username !== "recon_ci" || !schemas.has(target.searchParams.get("schema"))) {
  throw new Error("Refusing to seed outside the disposable GitHub Actions Recon database.");
}

const db = new PrismaClient();
async function main() {
  const site = await db.location.findFirstOrThrow({ where: { code: "TMS-MSP-01" }, select: { id: true, organizationId: true } });
  const manager = await db.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" }, select: { id: true } });
  // Migrations deliberately ship global rollout flags OFF. Only these synthetic
  // schemas activate the five workflows required by the canonical repair tests.
  const flags = ["VEHICLE_OPERATIONS_MASTER", "SHOP_OPERATIONS", "PARTS_OPERATIONS", "RETAIL_INVENTORY", "INVENTORY_INTAKE"];
  const result = await db.vehicleOperationsFeatureFlag.updateMany({
    where: { organizationId: site.organizationId, locationId: null, code: { in: flags } },
    data: { mode: "GENERAL", rolloutPercent: 100 },
  });
  if (result.count !== flags.length) throw new Error("Expected all five synthetic rollout flags.");
  if (process.env.RECON_CI_SUITE !== "browser-analytics") return;

  // Analytics smoke expects at least one open RO, even when this runner's DB
  // has never seen another browser test. The detailed historical tests still
  // create independent cohorts in their own exact-scope locations.
  const now = new Date();
  const scope = { organizationId: site.organizationId, locationId: site.id };
  const customer = await db.customer.create({ data: { organizationId: scope.organizationId, customerNumber: "RECON-CI-SMOKE", displayName: "Synthetic Recon CI customer" } });
  const vehicle = await db.vehicle.create({ data: { organizationId: scope.organizationId, vehicleNumber: "RECON-CI-SMOKE", make: "Toyota", model: "Camry", year: 2020, vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic CI only", vinValidationSource: "SYNTHETIC_CI" } });
  const intake = { ...scope, vehicleId: vehicle.id, customerId: customer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" };
  const visit = await db.serviceVisit.create({ data: { ...intake, arrivedAt: now, concernSummary: "Synthetic analytics smoke", consentStatus: "NOT_REQUIRED", transportMode: "DROP_OFF", createdByUserId: manager.id } });
  await db.repairOrder.create({ data: { ...intake, serviceVisitId: visit.id, repairOrderNumber: "RECON-CI-SMOKE", openedAt: now, stageStartedAt: now, ownerUserId: manager.id, targetAt: new Date(+now + 86400000), stage: "DIAGNOSIS", nextAction: "Synthetic analytics smoke" } });
}
main().catch(error => { console.error("Recon CI fixture failed:", error.message); process.exitCode = 1; }).finally(() => db.$disconnect());
