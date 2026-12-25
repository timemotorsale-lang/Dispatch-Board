import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";

const ready = expect.configure({ timeout: 30000 });

test("Customer 360 routes a returning sale and labels only visible active finance accounts", async ({ page, baseURL }) => {
  test.skip(process.env.PLAYWRIGHT_AFTER_SALE_PREVIEW !== "isolated" || baseURL !== "http://127.0.0.1:3223", "Isolated after-sale preview required.");
  test.setTimeout(220000);
  const connection = new URL(process.env.DATABASE_URL!);
  if (connection.hostname !== "127.0.0.1" || connection.port !== "55435" || connection.pathname !== "/camera_preview") throw new Error("Isolated database required.");
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  const [customerId, vehicleId, otherVehicleId, saleId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const name = "After Sale Preview " + customerId.slice(0, 8);
  const db = new PrismaClient();
  const organizationId = "org-time-motor-sales", email = "morgan.manager@local.test";
  const vin = "1HGCM82633A" + String(parseInt(vehicleId.slice(0, 8), 16) % 1000000).padStart(6, "0");
  const path = "/crm-next/customers/" + customerId;
  try {
    const owner = await db.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    for (const code of ["CRM_MASTER", "CRM_CASES"]) await db.customerCrmFeatureFlag.upsert({
      where: { organizationId_code: { organizationId, code } },
      update: { enabled: true, allowedUserIds: [owner.id] },
      create: { organizationId, code, enabled: true, allowedUserIds: [owner.id], rolloutPercent: 0 },
    });
    const location = await db.location.findFirstOrThrow({ where: { organizationId }, select: { id: true } });
    if (!await db.userLocationAccess.findFirst({ where: { userId: owner.id, locationId: location.id, validTo: null } })) {
      await db.userLocationAccess.create({ data: { userId: owner.id, locationId: location.id, validFrom: new Date("2025-01-01") } });
    }
    await db.customer.create({ data: { id: customerId, organizationId, ownerUserId: owner.id, customerNumber: "AFTER-" + customerId, displayName: name } });
    await db.vehicle.create({ data: { id: vehicleId, organizationId, vehicleNumber: "AFTER-" + vehicleId, vin, year: 2003, make: "Honda", model: "Accord" } });
    await db.vehicle.create({ data: { id: otherVehicleId, organizationId, vehicleNumber: "UNLINKED-" + otherVehicleId, vin: "2HGCM82633A" + vin.slice(-6) } });
    await db.customerVehicle.create({ data: { customerId, vehicleId, relationshipType: "OWNER", effectiveFrom: new Date("2025-12-01") } });
    const sale = await db.dealDeskDraft.create({ data: { id: saleId, organizationId, ownerUserId: owner.id, customerId, customerName: name,
      pathway: "retail-sale", status: "SOLD", vehicleReference: vin, snapshot: { "desk:identity": { vehicleId } } } });
    const before = await db.dealDeskDraft.findUniqueOrThrow({ where: { id: saleId }, select: { status: true, revision: true, snapshot: true } });
    expect(before.snapshot).toMatchObject({ "desk:soldVehicleId": vehicleId });
    const verifiedLease = await db.collectionAccount.create({ data: { organizationId, externalAccountId: "LEASE-" + customerId,
      buyerNameRaw: name, customerId, vehicleId, status: "CURRENT", accountType: "LEASE_TO_OWN" } });
    await db.collectionAccountEvent.create({ data: { organizationId, accountId: verifiedLease.id, type: "TYPE_CHANGE", userId: owner.id, after: { accountType: "LEASE_TO_OWN" } } });
    await db.collectionAccount.createMany({ data: [
      { organizationId, externalAccountId: "UNVERIFIED-" + customerId, buyerNameRaw: name, customerId, vehicleId, status: "CURRENT", accountType: "LEASE_TO_OWN" },
      { organizationId, externalAccountId: "PAID-" + customerId, buyerNameRaw: name, customerId, vehicleId, status: "PAID_OFF", accountType: "BHPH", closedStatus: "PAID_OFF" },
    ] });

    expect((await page.request.post("/api/auth/login", { data: { email, password: SHARED_DEVELOPMENT_PASSWORD } })).ok()).toBe(true);
    await page.goto(path);
    await ready(page.getByRole("heading", { name })).toBeVisible({ timeout: 30000 });
    await ready(page.getByRole("link", { name: "Active lease-to-own account" })).toBeVisible();
    await ready(page.getByText("Active BHPH account", { exact: true })).toHaveCount(0);
    await ready(page.getByText("Active account · type not verified", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Check in", exact: true }).click();
    for (const label of ["Retail sale / purchase", "Lease-to-own", "Rental", "Vehicle loaner", "Service / repair", "Warranty", "Insurance claim", "Ownership support"]) {
      await ready(page.getByLabel("Work category").locator("option", { hasText: label }).first()).toHaveCount(1);
    }
    await page.getByLabel("Work category").selectOption("daily-rental");
    await page.getByRole("button", { name: "Open Rental" }).click();
    await ready(page).toHaveURL(/pathway=daily-rental/);
    await ready(page.getByRole("link", { name: "Back to Customer 360" })).toHaveAttribute("href", path);
    await page.getByRole("link", { name: "Back to Customer 360" }).click();
    await page.getByRole("link", { name: "After-sale support", exact: true }).click();
    const panel = page.getByRole("region", { name: "After-sale support" });
    await ready(panel.getByRole("link", { name: "Start service / repair" })).toHaveCount(0);
    await panel.getByLabel("Previous sale or linked vehicle").selectOption("sale:" + saleId, { timeout: 12000 });
    await ready(panel.getByLabel("Previous sale or linked vehicle").locator("option:checked")).toContainText("Deal #" + sale.dealNumber);
    await ready(panel.getByRole("link", { name: "Start service / repair" })).toHaveAttribute("href", new RegExp("customerId=" + customerId + "&vehicleId=" + vehicleId + ".*previous-sale"));
    await panel.getByRole("link", { name: "Start service / repair" }).click();
    await ready(page).toHaveURL(new RegExp("/vehicles/repair-orders.*vehicleId=" + vehicleId), { timeout: 30000 });
    await ready(page.getByText(name, { exact: false }).first()).toBeVisible({ timeout: 30000 });
    await page.goto("/vehicles/repair-orders?" + new URLSearchParams({ customerId, vehicleId: otherVehicleId, intakeSource: "WALK_IN", fromAfterSale: "1" }));
    await ready(page.getByRole("heading", { name: "After-sale vehicle could not be verified" })).toBeVisible();
    await page.goto(path + "#previous-sale");
    await panel.getByLabel("Previous sale or linked vehicle").selectOption("sale:" + saleId, { timeout: 12000 });
    await panel.getByText("Other issues", { exact: true }).click();
    await panel.getByRole("link", { name: /Log warranty concern/ }).click();
    await ready(page).toHaveURL(/intent=warranty/);
    await ready(page.getByRole("heading", { name: /case/i }).first()).toBeVisible();
    const summary = "Brake concern " + customerId.slice(0, 8);
    await page.getByLabel("Case summary").fill(summary);
    const caseSaved = page.waitForResponse(res => res.url().endsWith("/api/concerns") && res.request().method() === "POST");
    await page.getByRole("button", { name: "Create Case", exact: true }).click();
    const createdCase = await caseSaved;
    expect(createdCase.ok(), await createdCase.text()).toBe(true);
    const caseId = (await createdCase.json()).concern.id;
    const savedCase = await db.concernCase.findUniqueOrThrow({ where: { id: caseId } });
    expect(savedCase.customerId).toBe(customerId);
    expect(savedCase.description).toContain("Warranty concern: " + summary);
    expect(savedCase.vehicleReference).toContain(vin);
    await page.goto("/crm-next/actions/new-case?" + new URLSearchParams({ customerId, intent: "warranty", vehicleId: otherVehicleId }));
    await ready(page.getByRole("heading", { name: "Warranty context could not be verified" })).toBeVisible();
    await ready(page.getByRole("button", { name: "Create Case", exact: true })).toHaveCount(0);
    await page.goto(path + "#previous-sale");
    await panel.getByLabel("Previous sale or linked vehicle").selectOption("sale:" + saleId, { timeout: 12000 });
    await panel.getByRole("link", { name: "Start insurance claim" }).click();
    await ready(page.getByRole("heading", { name: "Start claim intake" })).toBeVisible();
    await ready(page.locator('input[name="customerName"]')).toHaveValue(name);
    await ready(page.locator('input[name="vehicleVin"]')).toHaveValue(vin);
    const wrongVehicle = await page.request.post("/api/claims-workspace/claims", { data: { customerName: name,
      vehicleVin: vin, afterSaleCustomerId: customerId, afterSaleVehicleId: otherVehicleId } });
    expect(wrongVehicle.status()).toBe(400);
    await ready(page.locator('input[name="customerName"]')).toHaveJSProperty("readOnly", true);
    await ready(page.locator('input[name="vehicleVin"]')).toHaveJSProperty("readOnly", true);
    const claimResponse = page.waitForResponse(res => res.url().endsWith("/api/claims-workspace/claims") && res.request().method() === "POST");
    await page.getByRole("button", { name: "Start claim workspace", exact: true }).click();
    const savedClaim = await claimResponse;
    expect(savedClaim.status()).toBe(201);
    await ready(page).toHaveURL(/\/vehicles\/claims-workspace\?claimId=/);
    const claimId = new URL(page.url()).searchParams.get("claimId")!;
    expect(claimId).toBeTruthy();
    expect(await db.insuranceClaim.findUniqueOrThrow({ where: { id: claimId }, select: { customerId: true, vehicleId: true } })).toEqual({ customerId, vehicleId });
    await page.goto("/vehicles/claims-desk?" + new URLSearchParams({ customerId, vehicleId: otherVehicleId }));
    await ready(page.getByRole("heading", { name: "After-sale claim context could not be verified" })).toBeVisible();
    await page.goto("/crm-next/search?" + new URLSearchParams({ q: name }));
    const card = page.getByRole("article").filter({ has: page.getByRole("link", { name, exact: true }) });
    await ready(card.getByText("Active lease-to-own account", { exact: true })).toBeVisible();
    await ready(card.getByText("Active BHPH account", { exact: true })).toHaveCount(0);
    expect(await db.dealDeskDraft.findUniqueOrThrow({ where: { id: saleId }, select: { status: true, revision: true, snapshot: true } })).toEqual(before);
    const defaultLease = await db.collectionAccount.findUniqueOrThrow({ where: { organizationId_externalAccountId: { organizationId, externalAccountId: "UNVERIFIED-" + customerId } } });
    await page.goto("/collections/accounts/" + defaultLease.id + "?view=details&sheet=account");
    const typeForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Confirm or change type" }) });
    await ready(typeForm.locator('select[name="accountType"]')).toHaveValue("LEASE_TO_OWN");
    await typeForm.locator('input[name="reason"]').fill("Verified against the synthetic signed lease.");
    const typeResponse = page.waitForResponse(res => res.url().endsWith("/accounts/" + defaultLease.id + "/actions") && res.request().method() === "POST");
    await typeForm.getByRole("button", { name: "Confirm or change type" }).click();
    const savedType = await typeResponse;
    expect(savedType.ok(), await savedType.text()).toBe(true);
    expect(await db.collectionAccountEvent.count({ where: { organizationId, accountId: defaultLease.id, type: "TYPE_CONFIRMED" } })).toBe(1);
    await page.goto(path);
    await ready(page.getByRole("link", { name: "Active lease-to-own account" })).toHaveCount(1);
    await ready(page.getByText("Active account · type not verified", { exact: true })).toHaveCount(0);
    console.log("After-sale owner preview " + baseURL + path + "#previous-sale");
  } finally { await db.$disconnect(); }
});
