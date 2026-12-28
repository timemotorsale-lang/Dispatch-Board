import { expandReconCard } from "./helpers/expand-recon-card";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { prisma } from "@/server/db/client";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

const mode = process.env.TMS_RECON_TEST_MODE;
// Run twice with separately launched servers and fresh synthetic schemas. No production writes.
test.skip(mode !== "LIVE" && mode !== "OFF", "Requires explicit isolated TMS Recon test mode.");
test.use({ screenshot: "only-on-failure" });
test.setTimeout(180_000);

function assertIsolation() {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  if (!["postgres:", "postgresql:"].includes(db.protocol) ||
    db.hostname !== "127.0.0.1" || app.hostname !== "127.0.0.1" ||
    !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) {
    throw new Error("TMS Recon browser tests require a disposable local TMS Recon test schema and local server.");
  }
}

async function login(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { data: { email, password: "dispatch123!" } });
  expect(response.ok(), await response.text()).toBe(true);
}

async function fixtures(managerId: string, mechanicId: string) {
  const tag = `RECON-${randomUUID().slice(0, 8)}`;
  const site = { organizationId: location.organizationId, locationId: location.id };
  const now = new Date();
  const yesterday = new Date(now.getTime() - 86_400_000);
  const target = new Date(now.getTime() + 86_400_000);
  for (const code of ["VEHICLE_OPERATIONS_MASTER", "SHOP_OPERATIONS", "PARTS_OPERATIONS", "RETAIL_INVENTORY"]) {
    if (!(await prisma.vehicleOperationsFeatureFlag.findFirst({ where: { ...site, code } }))) {
      await prisma.vehicleOperationsFeatureFlag.create({ data: { ...site, code, mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } });
    }
  }
  const customerMarker = `SYNTHETIC CUSTOMER ${tag}`;
  const emailMarker = `${tag.toLowerCase()}@example.invalid`;
  const phoneMarker = "+15550193221";
  const nextActionMarker = `PRIVATE SYNTHETIC CUSTOMER NOTE ${tag}`;
  const customer = await prisma.customer.create({ data: {
    organizationId: site.organizationId, customerNumber: tag, displayName: customerMarker, email: emailMarker, phoneNumber: phoneMarker,
  } });
  const vehicle = await prisma.vehicle.create({ data: {
    organizationId: site.organizationId, vehicleNumber: tag, stockNumber: tag,
    year: 2019, make: "Honda", model: "Pilot", vinState: "NON_VIN_EXCEPTION",
    nonVinReason: "Synthetic TMS Recon fixture", vinValidationSource: "SYNTHETIC_E2E",
  } });
  const limitedSite = await prisma.location.create({ data: {
    organizationId: site.organizationId, code: `${tag}-OTHER`, name: "Synthetic restricted test location",
    timezone: "America/Chicago", city: "Test City", region: "MN",
  } });
  await prisma.vehicleCapabilityGrant.create({ data: {
    organizationId: site.organizationId, locationId: limitedSite.id, userId: mechanicId,
    capability: "REPAIR_ORDER_VIEW", effect: "DENY", constraints: {}, validFrom: yesterday,
  } });
  if (!(await prisma.vehicleCapabilityGrant.findFirst({ where: { ...site, userId: managerId, capability: "SERVICE_BILLING_VIEW" } }))) {
    await prisma.vehicleCapabilityGrant.create({ data: { ...site, userId: managerId, capability: "SERVICE_BILLING_VIEW", effect: "ALLOW", constraints: {}, validFrom: yesterday } });
  }
  const customerIntake = { ...site, vehicleId: vehicle.id, customerId: customer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" } as const;
  async function customerOrder(suffix: string, stage: "AUTHORIZATION" | "QUALITY_CONTROL", locationId: string = site.locationId) {
    const intake = { ...customerIntake, locationId };
    const visit = await prisma.serviceVisit.create({ data: {
      ...intake, arrivedAt: yesterday, concernSummary: nextActionMarker, consentStatus: "NOT_REQUIRED",
      transportMode: "DROP_OFF", createdByUserId: managerId,
    } });
    return prisma.repairOrder.create({ data: {
      ...intake, serviceVisitId: visit.id, repairOrderNumber: `${tag}-${suffix}`, stage,
      openedAt: yesterday, stageStartedAt: yesterday, targetAt: target, ownerUserId: managerId, nextAction: nextActionMarker,
    } });
  }
  const approval = await customerOrder("APPROVAL", "AUTHORIZATION");
  const quality = await customerOrder("QUALITY", "QUALITY_CONTROL");
  const denied = await customerOrder("RESTRICTED", "AUTHORIZATION", limitedSite.id);
  const inventoryVehicle = await prisma.vehicle.create({ data: {
    organizationId: site.organizationId, vehicleNumber: `${tag}-INV`, stockNumber: `${tag}-INV`,
    year: 2015, make: "Toyota", model: "Corolla", vinState: "NON_VIN_EXCEPTION",
    nonVinReason: "Synthetic TMS Recon inventory fixture", vinValidationSource: "SYNTHETIC_E2E",
  } });
  const owned = { ...site, vehicleId: inventoryVehicle.id, ownerUserId: managerId, targetAt: target, stageStartedAt: yesterday, nextAction: "Synthetic inventory inspection" };
  const inventoryUnit = await prisma.inventoryUnit.create({ data: {
    ...owned, inventoryNumber: `${tag}-INV`, financialAcquiredAt: yesterday,
  } });
  const inventoryIntake = { ...site, vehicleId: inventoryVehicle.id, inventoryUnitId: inventoryUnit.id, origin: "INVENTORY_RECON", intakeSource: "INVENTORY_RECON" } as const;
  const inventoryVisit = await prisma.serviceVisit.create({ data: {
    ...inventoryIntake, arrivedAt: yesterday, concernSummary: "Synthetic inventory inspection", consentStatus: "NOT_REQUIRED",
    transportMode: "INTERNAL_TRANSPORT", createdByUserId: managerId,
  } });
  const inventory = await prisma.repairOrder.create({ data: {
    ...owned, ...inventoryIntake, serviceVisitId: inventoryVisit.id, repairOrderNumber: `${tag}-INV`,
    openedAt: yesterday, stage: "DIAGNOSIS",
  } });
  await prisma.repairEstimateVersion.create({ data: {
    organizationId: site.organizationId, repairOrderId: approval.id, version: 1,
    lineItems: [{ key: "synthetic-labor", type: "LABOR", description: "Synthetic private estimate", quantity: 1, unitPriceCents: 931427 }],
    laborSubtotalCents: 931427, partsSubtotalCents: 0, feeSubtotalCents: 0, taxCents: 0, discountCents: 0, totalCents: 931427,
    taxBoundary: "Synthetic fixture", expiresAt: target, presentedAt: yesterday, presentationChannel: "INTERNAL", authorUserId: managerId,
  } });
  return { tag, approval, quality, denied, inventory, customerMarker, emailMarker, phoneMarker, nextActionMarker };
}

async function readEvidence(ids: string[]) {
  return {
    orders: await prisma.repairOrder.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } }),
    lifecycle: await prisma.shopReconLifecycle.findMany({ where: { repairOrderId: { in: ids } }, orderBy: { id: "asc" } }),
    events: await prisma.repairOrderStateEvent.findMany({ where: { repairOrderId: { in: ids } }, orderBy: { id: "asc" } }),
    estimates: await prisma.repairEstimateVersion.findMany({ where: { repairOrderId: { in: ids } }, orderBy: { id: "asc" } }),
  };
}

test("M1 independent board with scoped canonical orders, TV redaction and mobile view", async ({ page, browser }, testInfo) => {
  test.skip(mode !== "LIVE", "Requires independent LIVE test launch.");
  assertIsolation();
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const mechanic = await prisma.user.findUniqueOrThrow({ where: { email: "casey.mechanic@local.test" } });
  await login(page, manager.email);
  await prepareIsolatedRepairWorkday(page, "/recon-board");
  await page.goto("/recon-board");
  await expect(page.getByRole("heading", { name: "TMS Shop & Recon", exact: true })).toBeVisible();
  await expect(page.getByTestId("recon-totals")).toBeVisible();
  const baseline = Number((await page.getByTestId("recon-total-count").innerText()).replace(/,/g, ""));
  expect(Number.isFinite(baseline)).toBe(true);
  const fixture = await fixtures(manager.id, mechanic.id);
  const orders = [fixture.approval, fixture.quality, fixture.inventory, fixture.denied];
  const ids = orders.map(order => order.id);
  const before = await readEvidence(ids);
  await page.reload();
  await expect(page.getByTestId("recon-total-count")).toHaveText(String(baseline + orders.length));
  // M2 deliberately creates 105 higher-priority orders in this same schema.
  // Verify the full-board total above, then locate this unique fixture through
  // the same full-scope search staff use, rather than assuming page-one ranking.
  const scopedPath = `/recon-board?${new URLSearchParams({ q: fixture.tag, view: "board" })}`;
  await page.goto(scopedPath);
  await expect(page.getByTestId("recon-total-count")).toHaveText(String(orders.length));
  const board = page.getByTestId("recon-board");
  for (const column of ["Check-in", "Approval", "Repair", "Cosmetic", "Detail", "QC & Photos", "Done"]) {
    await expect(board.getByRole("heading", { name: column, exact: true })).toBeVisible();
  }
  for (const lane of ["Inventory Vehicles", "Customer Vehicles"]) {
    await expect(board.getByRole("heading", { name: lane, exact: true })).toBeVisible();
  }
  for (const order of orders) {
    const card = page.getByTestId(`recon-card-${order.id}`);
    await expect(card).toHaveCount(1);
    await expandReconCard(card);
    await expect(card).toContainText(order.repairOrderNumber);
  }
  const approvalCard = page.getByTestId(`recon-card-${fixture.approval.id}`);
  await expandReconCard(approvalCard);
  await expect(approvalCard).toContainText("2019 Honda Pilot");
  await expandReconCard(approvalCard);
  await expect(approvalCard).toContainText("Authorization");
  await expandReconCard(approvalCard);
  await expect(approvalCard).toContainText("$9,314.27");
  await expandReconCard(approvalCard);
  await expect(approvalCard).toContainText(manager.name);
  await expandReconCard(approvalCard);
  await expect(approvalCard).toContainText(fixture.nextActionMarker);
  await expandReconCard(page.getByTestId(`recon-card-${fixture.quality.id}`));
  await expect(page.getByTestId(`recon-card-${fixture.quality.id}`)).toContainText("Quality Control");
  await expandReconCard(page.getByTestId(`recon-card-${fixture.inventory.id}`));
  await expect(page.getByTestId(`recon-card-${fixture.inventory.id}`)).toContainText("Inspection");
  await expandReconCard(approvalCard);
  const classicHref = await approvalCard.getByRole("link", { name: "Open in Classic", exact: true }).getAttribute("href");
  const classic = new URL(classicHref!, page.url());
  expect(classic.pathname).toBe("/vehicles/repair-workbench");
  expect(classic.searchParams.get("repairOrderId")).toBe(fixture.approval.id);
  expect(classic.searchParams.get("returnTo")).toContain("/recon-board");
  await page.screenshot({ path: testInfo.outputPath("recon-desktop.png"), fullPage: true });

  // The dedicated TV route must redact at the server, not merely hide fields with CSS.
  await page.getByTestId("recon-board").getByText("More", { exact: true }).click();
  const tvLink = page.getByRole("link", { name: "TV mode", exact: true });
  await expect(tvLink).toBeVisible();
  const tvHref = await tvLink.getAttribute("href");
  expect(new URL(tvHref!, page.url()).pathname).toBe("/recon-board/tv");
  // TV intentionally shows unfiltered, paginated orders. Visit every real page
  // and verify server redaction even on the page where our private fixture lands.
  let tvNext: string | null = tvHref!;
  let approvalOccurrences = 0;
  const visited = new Set<string>();
  while (tvNext) {
    const url = new URL(tvNext, page.url());
    expect(url.pathname).toBe("/recon-board/tv");
    expect(visited.has(url.href), "TV pagination must advance").toBe(false);
    visited.add(url.href);
    const tvResponse = await page.goto(url.href);
    expect(tvResponse?.ok()).toBe(true);
    await expect(page.getByTestId("recon-board")).toBeVisible();
    const tvSource = await tvResponse!.text();
    for (const privateValue of [fixture.customerMarker, fixture.emailMarker, fixture.phoneMarker,
      fixture.nextActionMarker, "$9,314.27", "931427", manager.name]) {
      expect(tvSource, `TV HTML leaked ${privateValue}`).not.toContain(privateValue);
      await expect(page.locator("body")).not.toContainText(privateValue);
    }
    await expect(page.getByRole("link", { name: "Open in Classic", exact: true })).toHaveCount(0);
    const approval = page.getByTestId(`recon-card-${fixture.approval.id}`);
    const count = await approval.count();
    approvalOccurrences += count;
    if (count) {
      await expect(approval).toContainText(fixture.approval.repairOrderNumber);
      await page.screenshot({ path: testInfo.outputPath("recon-tv.png"), fullPage: true });
    }
    const next = page.getByTestId("recon-board").getByRole("link", { name: "Next", exact: true });
    tvNext = await next.count() ? await next.getAttribute("href") : null;
  }
  expect(visited.size).toBe(Math.ceil((baseline + orders.length) / 100));
  expect(approvalOccurrences).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(scopedPath);
  await expect(board).toBeVisible();
  await expect(page.getByTestId(`recon-card-${fixture.approval.id}`)).toBeVisible();
  expect(await board.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("recon-mobile.png"), fullPage: true });
  expect(await readEvidence(ids)).toEqual(before);

  // An eligible staff member may open the board, but an explicitly denied store and billing are never serialized.
  const mechanicContext = await browser.newContext();
  try {
    const mechanicPage = await mechanicContext.newPage();
    await login(mechanicPage, mechanic.email);
    await prepareIsolatedRepairWorkday(mechanicPage, "/recon-board");
    const response = await mechanicPage.goto(scopedPath);
    expect(response?.ok()).toBe(true);
    await expect(mechanicPage.getByTestId(`recon-card-${fixture.approval.id}`)).toBeVisible();
    await expect(mechanicPage.getByTestId(`recon-card-${fixture.denied.id}`)).toHaveCount(0);
    const source = await response!.text();
    expect(source).not.toContain(fixture.denied.repairOrderNumber);
    expect(source).not.toContain("931427");
    expect(source).not.toContain("$9,314.27");
  } finally {
    await mechanicContext.close();
  }

  const unauthorizedContext = await browser.newContext();
  try {
    const unauthorizedPage = await unauthorizedContext.newPage();
    await unauthorizedPage.goto("/recon-board/tv");
    await expect(unauthorizedPage).toHaveURL(url => url.pathname === "/login");
    await expect(unauthorizedPage.getByTestId("recon-board")).toHaveCount(0);
    await login(unauthorizedPage, "jordan.sales@local.test");
    for (const path of ["/recon-board", "/recon-board/tv"]) {
      const response = await unauthorizedPage.goto(path);
      await expect(unauthorizedPage.getByTestId("recon-board")).toHaveCount(0);
      expect(await response!.text()).not.toContain(fixture.approval.repairOrderNumber);
    }
  } finally {
    await unauthorizedContext.close();
  }

  // Follow the actual link to the original order; no new RO is created by reading the prototype.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(scopedPath);
  await expandReconCard(page.getByTestId(`recon-card-${fixture.approval.id}`));
  await page.getByTestId(`recon-card-${fixture.approval.id}`).getByRole("link", { name: "Open in Classic", exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === "/vehicles/repair-workbench" && url.searchParams.get("repairOrderId") === fixture.approval.id, { timeout: 60_000 });
  const back = page.getByRole("link", { name: /Back to TMS Shop & Recon/ }).first();
  await expect(back).toBeVisible({ timeout: 30_000 });
  await back.click();
  await expect(page).toHaveURL(url => url.pathname === "/recon-board" && url.searchParams.get("page") === "1" && url.searchParams.get("q") === fixture.tag, { timeout: 30_000 });
  await expect(page.getByTestId(`recon-card-${fixture.approval.id}`)).toBeVisible();
});

test("OFF board and TV are inaccessible to authenticated staff while Classic remains available", async ({ page }) => {
  test.skip(mode !== "OFF", "Requires independent OFF test launch.");
  assertIsolation();
  await login(page, "morgan.manager@local.test");
  await prepareIsolatedRepairWorkday(page, "/vehicles/repair-workbench");
  for (const path of ["/recon-board", "/recon-board/tv"]) {
    const response = await page.goto(path);
    // Next returns 200 for a streamed notFound response; assert the actual denial UI and absence of data.
    expect([200, 404]).toContain(response?.status());
    await expect(page.getByRole("heading", { name: "This shortcut is no longer available." })).toBeVisible();
    expect(await response!.text()).not.toContain('data-testid="recon-board"');
    await expect(page.getByTestId("recon-board")).toHaveCount(0);
  }
  const classic = await page.goto("/vehicles/repair-workbench?view=all");
  expect(classic?.ok()).toBe(true);
  await expect(page.getByRole("link", { name: "TMS Shop & Recon", exact: true })).toHaveCount(0);
});
