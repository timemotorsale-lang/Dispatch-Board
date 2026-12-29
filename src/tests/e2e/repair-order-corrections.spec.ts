import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { driveLocalTime } from "@/lib/test-drive-workflow";
import { isValidVin } from "@/lib/vin";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

test("repair workbench permits independent stage reporting and identity corrections on the same vehicle and RO", async ({ page }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(30_000);

  const database = new URL(process.env.DATABASE_URL ?? "");
  if (database.hostname !== "127.0.0.1" || !database.searchParams.get("schema")?.startsWith("dispatch_board_e2e_")) throw new Error("Use an isolated browser test database.");
  const vinTail = String(randomInt(100000, 999999));
  const vin = Array.from("0123456789X", digit => `1G1ZE5ST${digit}GF${vinTail}`).find(isValidVin)!;
  const tag = `CORRECT-${randomUUID().slice(0, 8)}`;
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const advisor = await prisma.user.findUniqueOrThrow({ where: { email: "alex.advisor@local.test" } });
  const site = { organizationId: location.organizationId, locationId: location.id };
  for (const code of ["VEHICLE_OPERATIONS_MASTER", "SHOP_OPERATIONS", "PARTS_OPERATIONS", "VEHICLE_REGISTRY"]) {
    const where = { ...site, code };
    const flag = await prisma.vehicleOperationsFeatureFlag.findFirst({ where });
    if (flag) await prisma.vehicleOperationsFeatureFlag.update({ where: { id: flag.id }, data: { mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } });
    else await prisma.vehicleOperationsFeatureFlag.create({ data: { ...where, mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } });
  }
  const customer = await prisma.customer.create({ data: { organizationId: site.organizationId, customerNumber: tag, displayName: `Synthetic customer ${tag}` } });
  const vehicle = await prisma.vehicle.create({ data: { organizationId: site.organizationId, vehicleNumber: tag, year: 2026, make: "Chevrolet", model: "Malibu", color: "Gray", vinState: "NON_VIN_EXCEPTION", nonVinReason: "Isolated test", vinValidationSource: "SYNTHETIC_E2E" } });
  await prisma.vehicleRelationship.create({ data: { organizationId: site.organizationId, vehicleId: vehicle.id, customerId: customer.id, relationshipType: "CUSTOMER_OWNER", effectiveFrom: new Date(), sourceCode: "SYNTHETIC_E2E" } });
  for (const code of ["VEHICLE_OPERATIONS_MASTER", "VEHICLE_REGISTRY"]) {
    const where = { organizationId: site.organizationId, locationId: null, code };
    const flag = await prisma.vehicleOperationsFeatureFlag.findFirst({ where });
    if (flag) await prisma.vehicleOperationsFeatureFlag.update({ where: { id: flag.id }, data: { mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } });
    else await prisma.vehicleOperationsFeatureFlag.create({ data: { ...where, mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } });
  }
  const yesterday = new Date(Date.now() - 86_400_000);
  const intake = { ...site, vehicleId: vehicle.id, customerId: customer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" } as const;
  const visit = await prisma.serviceVisit.create({ data: { ...intake, arrivedAt: yesterday, concernSummary: "Synthetic correction verification", consentStatus: "DOCUMENTED", consentReference: "Synthetic written consent", consentedAt: yesterday, transportMode: "DROP_OFF", createdByUserId: manager.id } });
  const order = await prisma.repairOrder.create({ data: { ...intake, serviceVisitId: visit.id, repairOrderNumber: tag, openedAt: yesterday, stageStartedAt: yesterday, ownerUserId: manager.id, targetAt: new Date(), nextAction: "Legacy estimate stage", stage: "ESTIMATE" } });
  expect((await page.request.post("/api/auth/login", { data: { email: manager.email, password: "dispatch123!" } })).ok()).toBe(true);
  const list = `/vehicles/repair-workbench?view=all&query=${tag}`;
  await prepareIsolatedRepairWorkday(page, list);
  await page.goto(list);
  await expect(page.getByText("VIN not recorded / unverified", { exact: true })).toBeVisible({ timeout: 30_000 });
  const disclosure = page.getByLabel(new RegExp(`Vehicle details for ${tag}`));
  await disclosure.click();
  await expect(page.getByText("Gray", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Full VIN", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: new RegExp(`Open ${tag} for`) }).click();
  const vehicleEdit = page.getByRole("button", { name: /Edit vehicle identity:/ });
  const dialog = page.getByRole("dialog");
  const closeSavedDialog = async () => {
    const close = dialog.getByRole("button", { name: "Close" });
    // A refreshed server tree may replace the frame (e.g. after reassignment), closing the editor automatically.
    await expect.poll(async () => !await dialog.isVisible() || await close.isEnabled()).toBe(true);
    if (await dialog.isVisible()) {
      try { await close.click({ timeout: 2000 }); }
      catch (error) { if (await dialog.isVisible()) throw error; }
    }
    await expect(dialog).toHaveCount(0);
  };
  await expect(page.getByText("Edit vehicle / owner / stage", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Correct stage", exact: true })).toHaveCount(0);
  await vehicleEdit.click();
  await expect(dialog).toHaveCount(0);
  const workbenchUrl = page.url();
  await vehicleEdit.dblclick();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Model year")).toHaveValue("2026");
  await expect(dialog.getByLabel("Correct stage")).toHaveCount(0);
  await expect(dialog.getByLabel("Responsible staff member")).toHaveCount(0);
  await expect(page).toHaveURL(workbenchUrl);
  await dialog.getByLabel("Model year").fill("2016");
  await dialog.getByLabel("Full VIN").fill(vin);
  await dialog.getByLabel("Correction reason").fill("Correct incorrectly entered model year");
  await dialog.getByRole("button", { name: "Save vehicle correction" }).click();
  await expect(dialog.getByText("Correction saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } })).year).toBe(2016);
  expect(await prisma.repairOrderTaskLink.count({ where: { repairOrderId: order.id } })).toBe(0);
  await closeSavedDialog();
  await expect(vehicleEdit).toContainText("2016");
  await page.reload();
  await vehicleEdit.dblclick();
  await expect(dialog.getByLabel("Model year")).toHaveValue("2016", { timeout: 30_000 });
  await dialog.getByLabel("Model year").fill("2017");
  page.once("dialog", prompt => prompt.dismiss());
  await page.keyboard.press("Escape");
  await expect(dialog.getByLabel("Model year")).toHaveValue("2017");
  page.once("dialog", prompt => prompt.accept());
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(vehicleEdit).toBeFocused();
  expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } })).year).toBe(2016);
  const ownerEdit = page.getByRole("button", { name: /Edit responsible staff:/ });
  await ownerEdit.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByLabel("Responsible staff member")).toBeVisible();
  await dialog.getByLabel("Responsible staff member").selectOption(advisor.id);
  await dialog.getByLabel("Correction reason").fill("Reassign service advisor responsibility");
  await dialog.getByRole("button", { name: "Save owner correction" }).click();
  await expect(dialog.getByText("Correction saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect((await prisma.repairOrder.findUniqueOrThrow({ where: { id: order.id } })).ownerUserId).toBe(advisor.id);
  await closeSavedDialog();
  await page.reload();
  await ownerEdit.dblclick();
  await expect(dialog.getByLabel("Responsible staff member")).toHaveValue(advisor.id, { timeout: 30_000 });
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.locator("summary").filter({ hasText: /^Tools/ }).click();
  await page.getByRole("button", { name: "Change RO target" }).click();
  const target = new Date(Math.floor((Date.now() + 3 * 86400000) / 60000) * 60000);
  await dialog.getByLabel("RO target", { exact: true }).fill(driveLocalTime(target, location.timezone));
  await dialog.getByLabel("Correction reason").fill("Correct internal scheduling target");
  await dialog.getByRole("button", { name: "Save target correction" }).click();
  await expect(dialog.getByText("Correction saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await closeSavedDialog();
  expect((await prisma.repairOrder.findUniqueOrThrow({ where: { id: order.id } })).targetAt).toEqual(target);
  expect((await prisma.serviceVisit.findUniqueOrThrow({ where: { id: visit.id } })).promisedAt).toEqual(visit.promisedAt);
  expect((await prisma.repairOrderTaskLink.findFirstOrThrow({ where: { repairOrderId: order.id, assignmentKey: "RO_OWNER" }, include: { task: true } })).task.dueAt).toEqual(target);
  await expect(page.getByRole("button", { name: /Edit internal RO target:/i })).toBeVisible();
  const nextAction = page.getByRole("region", { name: "Next action" });
  const workflowLink = nextAction.getByRole("link").first();
  const workflowHref = await workflowLink.getAttribute("href");
  expect(workflowHref).toBeTruthy();
  // The blue workflow control itself must distinguish single- and double-click.
  const beforeStageClick = page.url();
  await workflowLink.dblclick({ delay: 80 });
  await expect(dialog.getByLabel("Correct stage").locator('option[value="parts"]')).toBeEnabled();
  await expect(dialog.getByLabel("Model year")).toHaveCount(0);
  await page.waitForTimeout(700); // No deferred single-click may navigate once the editor opens.
  await expect(page).toHaveURL(beforeStageClick);
  await expect(dialog).toBeVisible();
  const stage = page.locator("section").filter({ has: page.getByRole("heading", { name: "Recorded stage / next action", exact: true }) }).last();
  const initial = await prisma.repairOrder.findUniqueOrThrow({ where: { id: order.id } });
  await dialog.getByLabel("Correct stage").selectOption("parts");
  await dialog.getByLabel("Correction reason").fill("Parts operations in progress; older paperwork is incomplete");
  await dialog.getByRole("button", { name: "Save stage correction" }).click();
  await expect(dialog.getByText("Correction saved. The reported stage has been updated.")).toBeVisible({ timeout: 30_000 });
  await closeSavedDialog();
  const reportedLink = nextAction.getByRole("link", { name: "Open Parts operations", exact: true });
  await expect(reportedLink).toHaveAttribute("href", /tool=partsOperations/);
  await expect(nextAction.getByRole("link", { name: /^Required:/ })).toHaveAttribute("href", workflowHref!);
  // Wait for the saved stage to be reflected in the refreshed workbench before testing its normal action.
  await expect(page.getByRole("button", { name: /Edit recorded stage.*Parts operations/i })).toBeVisible();
  await reportedLink.dblclick({ delay: 80 });
  await expect(dialog.getByLabel("Correct stage")).toHaveValue("parts");
  await dialog.getByRole("button", { name: "Close" }).click();
  await reportedLink.click();
  await expect(page).toHaveURL(/tool=partsOperations/);
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: /Edit recorded stage.*Parts operations/i }).dblclick();
  await expect(dialog.getByLabel("Correct stage")).toHaveValue("parts", { timeout: 30_000 });
  await dialog.getByRole("button", { name: "Close" }).click();
  const before = await prisma.repairOrder.findUniqueOrThrow({ where: { id: order.id } });
  expect(before.stage).toBe(initial.stage);
  expect(before.nextAction).toBe(initial.nextAction);
  expect(before.stageStartedAt).toEqual(initial.stageStartedAt);
  expect(before.vehicleId).toBe(vehicle.id);
  expect(before.serviceVisitId).toBe(visit.id);
  expect(await prisma.repairAuthorization.count({ where: { repairOrderId: order.id } })).toBe(0);
  expect(await prisma.repairOrderStateEvent.count({ where: { repairOrderId: order.id, version: before.version } })).toBe(0);
  await page.goto(list);
  await expect(page.getByText("Parts operations", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(`Open ${tag} for`) }).click();
  await expect(page.getByText("Staff-reported stage", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Next action" }).getByRole("link", { name: "Open Parts operations", exact: true })).toHaveAttribute("href", /tool=partsOperations/);
  await expect(page.getByRole("region", { name: "Next action" })).toBeVisible();
  await page.goto(list);
  await page.getByRole("link", { name: `Edit details for ${tag}` }).click();
  await stage.getByLabel("Correct stage").selectOption("repair");
  await stage.getByLabel("Correction reason").fill("Confirm repair is the reported stage");
  await stage.getByRole("button", { name: "Save stage correction" }).click();
  await expect(stage.getByRole("status")).toContainText("Correction saved");
  await page.reload();
  await expect(stage.getByLabel("Correct stage")).toHaveValue("repair");
  await stage.getByLabel("Correct stage").selectOption("auto");
  await stage.getByLabel("Correction reason").fill("Restore automatic tracking");
  await stage.getByRole("button", { name: "Save stage correction" }).click();
  await expect(stage.getByRole("status")).toContainText("Correction saved");
  await page.reload();
  await expect(stage.getByLabel("Correct stage")).toHaveValue("");
  const savedVehicle = await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
  expect(savedVehicle.vin).toBe(vin);
  await page.goto(list);
  await expect(page.getByText(`VIN · ${vinTail}`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(new RegExp(`Vehicle details for ${tag}`)).click();
  await expect(page.getByText(vin, { exact: true })).toBeVisible();
  const related = { organizationId: site.organizationId, repairOrderId: order.id };
  const estimate = await prisma.repairEstimateVersion.create({ data: {
    ...related, version: 1, lineItems: [{ key: "labor-1", type: "LABOR", description: "Synthetic bracket", quantity: 1, unitPriceCents: 1500, laborGuideMinutes: 15 }],
    laborSubtotalCents: 1500, partsSubtotalCents: 0, feeSubtotalCents: 0, taxCents: 0, discountCents: 0, totalCents: 1500,
    taxBoundary: "Synthetic fixture", expiresAt: new Date(Date.now() + 86_400_000), presentedAt: yesterday, presentationChannel: "INTERNAL", authorUserId: manager.id,
  } });
  await prisma.repairAuthorization.create({ data: {
    ...related, estimateVersionId: estimate.id, disposition: "ACCEPTED", channel: "IN_PERSON", authorizedLineKeys: ["labor-1"],
    authorizedAmountCents: 1500, decisionActorType: "CUSTOMER", decisionActorName: customer.displayName, decidedByUserId: manager.id, reason: "Synthetic approved estimate fixture", decidedAt: yesterday,
  } });
  await page.getByRole("link", { name: `Edit details for ${tag}` }).click();
  await stage.getByLabel("Correct stage").selectOption("parts");
  await stage.getByLabel("Correction reason").fill("Reconcile saved approval with parts readiness");
  await stage.getByRole("button", { name: "Save stage correction" }).click();
  await expect(stage.getByRole("status")).toContainText("Correction saved", { timeout: 30_000 });
  await page.goto(list);
  await expect(page.getByText("Parts operations", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(await prisma.repairAuthorization.count({ where: related })).toBe(1);
  expect(await prisma.repairJob.count({ where: related })).toBe(0);
  expect((await page.request.post("/api/auth/login", { data: { email: "casey.mechanic@local.test", password: "dispatch123!" } })).ok()).toBe(true);
  const deniedVehicle = await page.request.post(`/api/repair-orders/${order.id}/corrections`, { data: { kind: "vehicle", expectedVersion: savedVehicle.version, idempotencyKey: randomUUID(), reason: "Unauthorized identity attempt", year: 2020, make: savedVehicle.make, model: savedVehicle.model, color: savedVehicle.color, vin: savedVehicle.vin, licensePlate: savedVehicle.licensePlate } });
  expect(deniedVehicle.status()).toBe(403);
  expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } })).year).toBe(2016);
  expect((await prisma.repairOrder.findUniqueOrThrow({ where: { id: order.id } })).ownerUserId).toBe(advisor.id);
  expect((await page.request.post("/api/auth/login", { data: { email: "pat.parts@local.test", password: "dispatch123!" } })).ok()).toBe(true);
  const endpoint = `/api/repair-orders/${order.id}/corrections`;
  const permission = await page.request.get(endpoint);
  expect(permission.ok()).toBe(true);
  const permissionData = await permission.json();
  expect(permissionData.canEditStage).toBe(false);
  expect(permissionData.canEditTarget).toBe(false);
  const deniedTarget = await page.request.post(endpoint, { data: { kind: "target", targetLocal: "2030-01-02T12:00", expectedVersion: permissionData.version, reason: "Synthetic forbidden target change", idempotencyKey: randomUUID() } });
  expect(deniedTarget.status()).toBe(403);
  const deniedStage = await page.request.post(endpoint, { data: { kind: "stage", stage: "repair", expectedVersion: permissionData.version, reason: "Synthetic forbidden stage report", idempotencyKey: randomUUID() } });
  expect(deniedStage.status()).toBe(403);
  expect((await prisma.repairOrder.findUniqueOrThrow({ where: { id: order.id } })).version).toBe(permissionData.version);
});
