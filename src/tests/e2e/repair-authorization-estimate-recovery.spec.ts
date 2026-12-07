import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { repairReviewHref } from "@/lib/repair-workflow-review";
import { createSessionExpiry, createSessionToken, hashSessionToken, SESSION_COOKIE_NAME } from "@/server/auth/session";
import { prisma } from "@/server/db/client";
import { disconnectDailyWorkflowDatabase, resetDailyWorkflowState } from "./daily-workflow.setup";

test.setTimeout(150_000);
test.afterAll(disconnectDailyWorkflowDatabase);

test("same-RO estimate recovery opens the current version and persists authorization", async ({ page, baseURL }) => {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  if (!["postgres:", "postgresql:"].includes(db.protocol) || db.hostname !== "127.0.0.1" ||
    !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_")) {
    throw new Error("Use a disposable loopback E2E database schema.");
  }
  await resetDailyWorkflowState();
  const organization = await prisma.organization.findUniqueOrThrow({ where: { code: "TIME_MOTOR_SALES" } });
  const location = await prisma.location.findUniqueOrThrow({ where: { organizationId_code: { organizationId: organization.id, code: "TMS-MSP-01" } } });
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  for (const code of ["VEHICLE_OPERATIONS_MASTER", "SHOP_OPERATIONS", "RETAIL_INVENTORY"] as const) {
    await prisma.vehicleOperationsFeatureFlag.upsert({
      where: { organizationId_locationId_code: { organizationId: organization.id, locationId: location.id, code } },
      create: { organizationId: organization.id, locationId: location.id, code, mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] },
      update: { mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] },
    });
  }
  const token = createSessionToken();
  await prisma.session.create({ data: { tokenHash: hashSessionToken(token), expiresAt: createSessionExpiry(), userId: manager.id } });
  await page.context().addCookies([{ name: SESSION_COOKIE_NAME, value: token, url: baseURL! }]);
  await page.addLocatorHandler(page.getByRole("button", { name: "Dismiss reminder", exact: true }), async button => { await button.click(); });

  const tag = `SYN-ESTIMATE-${randomUUID().slice(0, 8)}`;
  const vehicle = await prisma.vehicle.create({ data: { organizationId: organization.id, vehicleNumber: tag, year: 2020, make: "Example", model: "Test vehicle", vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic test", vinValidationSource: "SYNTHETIC_E2E" } });
  const arrivedAt = new Date(Date.now() - 60_000);
  const inventory = await prisma.inventoryUnit.create({ data: { organizationId: organization.id, locationId: location.id, vehicleId: vehicle.id, inventoryNumber: tag, ownerUserId: manager.id, stageStartedAt: arrivedAt, financialAcquiredAt: arrivedAt, targetAt: new Date(Date.now() + 86_400_000), nextAction: "Present synthetic estimate" } });
  const shared = { organizationId: organization.id, locationId: location.id, vehicleId: vehicle.id, inventoryUnitId: inventory.id, origin: "INVENTORY_RECON", intakeSource: "INVENTORY_RECON" } as const;
  const visit = await prisma.serviceVisit.create({ data: { ...shared, arrivedAt, concernSummary: "Synthetic estimate recovery", consentStatus: "NOT_REQUIRED", transportMode: "INTERNAL_TRANSPORT", createdByUserId: manager.id } });
  const order = await prisma.repairOrder.create({ data: { ...shared, serviceVisitId: visit.id, repairOrderNumber: tag, openedAt: arrivedAt, stageStartedAt: arrivedAt, targetAt: new Date(Date.now() + 86_400_000), ownerUserId: manager.id, stage: "AUTHORIZATION", nextAction: "Present synthetic estimate" } });
  await prisma.repairDiagnosisVersion.create({ data: { organizationId: organization.id, repairOrderId: order.id, version: 1, concern: "Synthetic scope", symptoms: [], tests: [], evidence: [], cause: "Synthetic finding", uncertainty: "LOW", recommendation: "Complete synthetic work", proposedCorrection: "Synthetic repair", technicianUserId: manager.id, diagnosedAt: arrivedAt } });

  const authorizationHref = repairReviewHref(order.id, "authorization", { workflow: "shop" });
  await page.goto(authorizationHref);
  await expect(page.getByText("No presented estimate", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Record authorization decision" })).toHaveCount(0);
  await page.getByRole("status").filter({ hasText: "No presented estimate" }).getByRole("link", { name: "Open estimate" }).click();
  await expect(page).toHaveURL(new RegExp(`repairOrderId=${order.id}&step=estimate&workflow=shop`));
  await page.getByLabel("What is being added?").fill("Synthetic repair labor");
  await page.getByLabel("What should be done?").fill("Complete synthetic repair");
  await page.getByLabel("Unit price ($)", { exact: true }).fill("125");
  await page.getByRole("button", { name: "Add line to estimate" }).click();
  await page.getByRole("button", { name: "Present estimate version" }).click();
  await page.getByRole("link", { name: "Continue to authorization" }).click();
  await expect(page.getByText("Current estimate version", { exact: true })).toBeVisible();
  await expect(page.getByText("v1 · $125.00", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Record authorization decision" })).toBeDisabled();
  await page.getByLabel("Decision actor", { exact: true }).fill("Synthetic approver");
  await page.getByLabel("Decision time", { exact: true }).fill(await page.evaluate(() => {
    const now = new Date();
    return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }));
  await page.getByRole("button", { name: "Record authorization decision" }).click();

  await expect.poll(() => prisma.repairAuthorization.count({ where: { repairOrderId: order.id, disposition: "ACCEPTED", estimateVersion: { version: 1 } } })).toBe(1);
  expect(await prisma.repairEstimateVersion.count({ where: { repairOrderId: order.id } })).toBe(1);
  await page.goto(authorizationHref);
  await expect(page.getByText("Current estimate version", { exact: true })).toBeVisible();
  await expect(page.getByText("v1 · $125.00", { exact: true })).toBeVisible();
});
