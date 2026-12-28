import { expandReconCard } from "./helpers/expand-recon-card";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { prisma } from "@/server/db/client";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

test.skip(process.env.TMS_RECON_TEST_MODE !== "LIVE", "Requires explicit isolated TMS Recon LIVE fixture.");
test.setTimeout(120_000);
test.use({ screenshot: "only-on-failure" });

test("canonical service reopen returns only the affected RO to active Recon work without erasing its exit history", async ({ page }) => {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  if (!["postgres:", "postgresql:"].includes(db.protocol) || db.hostname !== "127.0.0.1" || app.hostname !== "127.0.0.1" ||
      !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw new Error("Synthetic local preview only.");
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const site = { organizationId: location.organizationId, locationId: location.id };
  const tag = `REOPEN-${randomUUID().slice(0,8)}`;
  const now = new Date(), openedAt = new Date(+now - 86_400_000), exitedAt = new Date(+now - 3600_000), targetAt = new Date(+now + 86_400_000);
  const customer = await prisma.customer.create({ data: { organizationId: site.organizationId, customerNumber: tag, displayName: `Synthetic ${tag}` } });
  const vehicle = await prisma.vehicle.create({ data: { organizationId: site.organizationId, vehicleNumber: tag, stockNumber: tag, year: 2019, make: "Honda", model: "Pilot", vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic reopening fixture", vinValidationSource: "SYNTHETIC_E2E" } });
  const intake = { ...site, vehicleId: vehicle.id, customerId: customer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" } as const;
  async function seedClosed(suffix: string) {
    const visit = await prisma.serviceVisit.create({ data: { ...intake, arrivedAt: openedAt, concernSummary: "Synthetic handoff", consentStatus: "NOT_REQUIRED", transportMode: "DROP_OFF", createdByUserId: manager.id } });
    // Seed a historical verified Classic close and shop exit; the reopen itself uses the real canonical command.
    const order = await prisma.repairOrder.create({ data: { ...intake, serviceVisitId: visit.id, repairOrderNumber: `${tag}-${suffix}`, openedAt, stageStartedAt: exitedAt, targetAt, ownerUserId: manager.id, stage: "CLOSED", operatingState: "CLOSED", closedAt: exitedAt, version: 1, nextAction: "Service visit closed" } });
    await prisma.enterpriseAggregateVersion.create({ data: { ...site, domain: "SHOP_OPERATIONS", subjectType: "REPAIR_ORDER", subjectId: order.id, version: 1 } });
    const lifecycle = await prisma.shopReconLifecycle.create({ data: { ...site, repairOrderId: order.id, stage: "VEHICLE_HANDOVER_SHOP_EXIT", operatingState: "CLOSED", ownerUserId: manager.id, zoneCode: "Z16_RELEASE", stageStartedAt: exitedAt, targetAt, nextAction: "Shop exit completed", blockerCodes: [], version: 1, scopeVersion: 1, lastSavedByUserId: manager.id, lastSavedAt: exitedAt } });
    await prisma.shopReconLifecycleEvent.create({ data: { organizationId: site.organizationId, lifecycleId: lifecycle.id, repairOrderId: order.id, sequence: 1, eventType: "STAGE_COMPLETED", fromStage: "VEHICLE_HANDOVER_SHOP_EXIT", toStage: "VEHICLE_HANDOVER_SHOP_EXIT", fromOperatingState: "ACTIVE", toOperatingState: "CLOSED", scopeVersion: 1, actorUserId: manager.id, reason: "Synthetic historical verified shop exit", payload: { transitionMetadata: { source: "CLASSIC" } }, correlationId: randomUUID(), occurredAt: exitedAt } });
    const invoice = await prisma.serviceInvoicePackage.create({ data: { organizationId: site.organizationId, repairOrderId: order.id, version: 1, status: "READY", lineItems: [{ key: "inspection", description: "Synthetic inspection", quantity: 1, unitPriceCents: 10000 }], authorizedTotalCents: 10000, installedPartsCostCents: 0, clockedLaborMinutes: 60, sourceSnapshot: { source: "Synthetic historical invoice" }, mismatchCodes: [], createdByUserId: manager.id, reason: "Synthetic historical invoice", generatedAt: exitedAt } });
    await prisma.repairOrderClosureEvent.create({ data: { organizationId: site.organizationId, repairOrderId: order.id, invoicePackageId: invoice.id, version: 1, type: "CLOSED", finalOdometer: 50000, keysVerified: true, recipientName: "Synthetic recipient", handoffEvidence: ["Synthetic verified handoff"], priorStage: "HANDOFF", resultingStage: "CLOSED", actorUserId: manager.id, reason: "Synthetic historical customer handover", correlationId: randomUUID(), occurredAt: exitedAt } });
    return { order, lifecycle };
  }
  const selected = await seedClosed("FIRST"), sibling = await seedClosed("SECOND");
  const auth = await page.request.post("/api/auth/login", { data: { email: manager.email, password: "dispatch123!" } });
  expect(auth.ok(), await auth.text()).toBe(true);
  await prepareIsolatedRepairWorkday(page, "/recon-board");
  const path = `/recon-board?q=${tag}`;
  await page.goto(`${path}&recent=1`);
  const card = page.getByTestId(`recon-card-${selected.order.id}`), other = page.getByTestId(`recon-card-${sibling.order.id}`);
  await expandReconCard(card);
  await expect(card.getByText("Customer handover completed", { exact: true })).toBeVisible();
  await expandReconCard(other);
  await expect(other.getByText("Exit confirmed")).toBeVisible();
  const data = { action: "REOPEN_REPAIR_ORDER", subjectId: selected.order.id, reason: "Synthetic follow-up closeout review", occurredAt: new Date().toISOString(), idempotencyKey: randomUUID() };
  const reopen = await page.request.post("/api/service-close-parts", { data });
  expect(reopen.ok(), await reopen.text()).toBe(true);
  const repeat = await page.request.post("/api/service-close-parts", { data });
  expect(repeat.ok(), await repeat.text()).toBe(true);
  expect((await repeat.json()).duplicate).toBe(true);
  expect(await prisma.repairOrder.findUnique({ where: { id: selected.order.id } })).toMatchObject({ closedAt: null, stage: "HANDOFF", operatingState: "ACTIVE", version: 2 });
  expect(await prisma.repairOrderClosureEvent.findMany({ where: { repairOrderId: selected.order.id }, orderBy: { version: "asc" }, select: { type: true, keysVerified: true, version: true } })).toEqual([{ type: "CLOSED", keysVerified: true, version: 1 }, { type: "REOPENED", keysVerified: false, version: 2 }]);
  expect(await prisma.repairOrder.findUnique({ where: { id: sibling.order.id } })).toMatchObject({ closedAt: exitedAt, stage: "CLOSED", version: 1 });
  await page.reload();
  await expect(card).toHaveCount(0);
  await expandReconCard(other);
  await expect(other.getByText("Exit confirmed")).toBeVisible();
  await page.goto(path);
  await expect(card).toBeVisible();
  await expandReconCard(card);
  await expect(card.getByText("Exit confirmed")).toHaveCount(0);
  await expandReconCard(card);
  await expect(card.getByText("Reopened — review handoff", { exact: true })).toBeVisible();
  await expandReconCard(card);
  await expect(card.locator("[data-recon-operating-state]")).toHaveText("Active");
  await expandReconCard(card);
  await expect(card.getByText("Exit not verified")).toHaveCount(0);
  await expandReconCard(card);
  await card.getByText("Details", { exact: true }).click();
  await expandReconCard(card);
  await expect(card.getByText("Review reopened service close", { exact: true })).toBeVisible();
  await expandReconCard(other);
  await expect(other.getByText("Exit confirmed")).toBeVisible();
  expect(await prisma.shopReconLifecycle.findUnique({ where: { id: selected.lifecycle.id } })).toMatchObject({ stage: "VEHICLE_HANDOVER_SHOP_EXIT", operatingState: "CLOSED", version: 1 });
  expect(await prisma.shopReconLifecycleEvent.count({ where: { lifecycleId: selected.lifecycle.id } })).toBe(1);
  expect(await prisma.repairOrder.count({ where: { vehicleId: vehicle.id } })).toBe(2);
  expect(await prisma.serviceInvoicePackage.count({ where: { repairOrderId: { in: [selected.order.id, sibling.order.id] } } })).toBe(2);
});
