import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { assertIsolatedAccountingPreview, openAccountingSection } from "./accounting-preview-fixture";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";

const organizationId = "org-time-motor-sales";
const managerEmail = "morgan.manager@local.test";
const consolePath = "/legal-accounting/accounting";
const api = "/api/accounting-console";
const issue = new Date("2026-09-20");
const oct = new Date("2026-10-03");

test("purchases reuse vendor bill entry and a single batch payment with an accurate month cutoff", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(90_000);
  page.setDefaultTimeout(12_000);
  assertIsolatedAccountingPreview();
  const db = new PrismaClient(), tag = "buy-" + randomUUID().slice(0, 12);
  const manager = await db.user.findUniqueOrThrow({ where: { email: managerEmail } });
  const vendor = await db.vendor.create({ data: { organizationId, vendorNumber: tag, name: "Fixture " + tag, normalizedName: tag, category: "RECON_REPAIR_VENDOR" } });
  const linkedVehicle = await db.vehicle.create({ data: { organizationId, vehicleNumber: tag, make: "Fixture", model: "Repair vehicle" } });
  const common = { organizationId, vendorId: vendor.id, createdById: manager.id, issueDate: issue, dueDate: issue, amountCents: 12300,
    status: "POSTED", title: "Fixture repair", sourceReference: tag };
  const work = await db.vendorWorkJob.create({ data: { organizationId, vendorId: vendor.id, jobNumber: tag, vehicleReference: "Fixture VIN",
    workType: "Repair", serviceDate: issue } });
  try {
    await db.vendorBillingDocument.createMany({ data: [
      { ...common, direction: "RECEIVABLE", number: tag + "-loan", normalizedNumber: tag + "-loan", kind: "OPENING_BALANCE" },
      { ...common, direction: "PAYABLE", number: tag + "-loan-payable", normalizedNumber: tag + "-loan-payable", kind: "OPENING_BALANCE" }
    ] });
    for (const suffix of ["A", "B"]) {
      const document = await db.vendorBillingDocument.create({ data: { ...common, direction: "PAYABLE", number: tag + "-" + suffix, normalizedNumber: tag + "-" + suffix } });
      await db.vendorBillingLine.create({ data: { organizationId, vendorId: vendor.id, documentId: document.id, description: "Repair", amountCents: 12300,
        workJobId: work.id, purchaseItem: "repair", purchaseAccount: "5100" } });
    }
    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    const login = await page.request.post("/api/auth/login", { data: { email: managerEmail, password: SHARED_DEVELOPMENT_PASSWORD } });
    expect(login.ok()).toBe(true);
    const reviewed = await page.request.post("/api/vendors/" + vendor.id + "/billing", { data: {
      action: "REVIEW_WORK", commandKey: randomUUID(), workJobId: work.id, vehicleId: linkedVehicle.id,
      approvedAmount: "246", evidenceReference: "Synthetic work acceptance", accepted: true
    } });
    expect(reviewed.ok(), await reviewed.text()).toBe(true);
    const billUrl = api + "?section=bills&q=" + tag;
    const cutoff = await page.request.get(billUrl + "&month=2026-09");
    expect(cutoff.ok(), await cutoff.text()).toBe(true);
    expect((await cutoff.json()).bills.map((row: { number: string }) => row.number).sort()).toEqual([tag + "-A", tag + "-B"]);
    await page.goto(consolePath);
    await openAccountingSection(page, "Bills");
    await page.getByRole("button", { name: "Receive vendor bill", exact: true }).click();
    await page.getByLabel("Vendor name or number").fill(tag);
    await page.getByRole("button", { name: "Find vendor", exact: true }).click();
    await page.getByRole("link", { name: "Receive bill", exact: true }).click();
    const draft = page.getByRole("dialog", { name: "Receive vendor bill" });
    await draft.getByLabel("Vendor invoice number").fill(tag + "-draft");
    await draft.getByLabel("Description", { exact: true }).first().fill("Services fixture bill");
    await draft.getByLabel("Original invoice / agreement reference").fill(tag);
    await draft.getByRole("combobox", { name: "Purchase item", exact: true }).selectOption("towing");
    await expect(draft.getByRole("combobox", { name: "Suggested category", exact: true })).toHaveValue("5100");
    await draft.getByRole("combobox", { name: "Suggested category", exact: true }).selectOption("1200");
    await draft.getByLabel("Amount", { exact: true }).fill("45.50");
    await draft.getByRole("combobox", { name: "Work ticket", exact: true }).selectOption(work.id);
    await draft.getByRole("button", { name: "Receive vendor bill", exact: true }).click();
    await expect(draft).toBeHidden();
    const saved = await db.vendorBillingDocument.findFirstOrThrow({ where: { vendorId: vendor.id, number: tag + "-draft" }, include: { lines: true } });
    expect(saved).toMatchObject({ status: "DRAFT", lines: [{ workJobId: work.id, purchaseItem: "towing", purchaseAccount: "1200", amountCents: 4550 }] });
    await page.getByRole("button", { name: "Record repair batch payment", exact: true }).click();
    const payment = page.getByRole("dialog", { name: "Record repair batch payment" });
    await payment.getByLabel("Payment date", { exact: true }).fill(oct.toISOString().slice(0, 10));
    await payment.getByLabel("Bank or check reference").fill(tag + "-check");
    await payment.getByLabel("Actual bank payment").fill("246");
    await payment.getByRole("checkbox", { name: new RegExp(tag + "-A") }).check();
    await payment.getByRole("checkbox", { name: new RegExp(tag + "-B") }).check();
    await payment.getByLabel("I verified this payment was made").check();
    await payment.getByRole("button", { name: "Record repair batch payment", exact: true }).click();
    await expect(payment).toBeHidden();
    expect(await db.vendorBillingSettlement.count({ where: { vendorId: vendor.id, kind: "PAYMENT" } })).toBe(1);
    expect((await (await page.request.get(billUrl + "&filter=PAID")).json()).bills).toHaveLength(2);
    expect((await (await page.request.get(billUrl + "&month=2026-09")).json()).bills).toEqual([
      expect.objectContaining({ balance: 12300 }), expect.objectContaining({ balance: 12300 })
    ]);
    await page.getByRole("link", { name: "Back to Accounting Console" }).click();
    await page.getByLabel("Search vendor or bill").fill(tag);
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.getByRole("button", { name: "Paid / settled", exact: true }).click();
    await expect(page.getByRole("link", { name: "View payment", exact: true })).toHaveCount(2);
    await expect(page.getByRole("link", { name: "Record payment", exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "View payment", exact: true }).first().click();
    await expect(page.getByRole("region", { name: "Vendor billing and agreements" }).getByText(tag + "-check", { exact: true })).toBeVisible();
  } finally {
    const where = { organizationId, vendorId: vendor.id };
    await db.$transaction([
      db.vendorBillingAllocation.deleteMany({ where }), db.vendorBillingSettlement.deleteMany({ where }),
      db.vendorBillingDueItem.deleteMany({ where }), db.vendorBillingLine.deleteMany({ where }), db.vendorBillingEvent.deleteMany({ where }),
      db.vendorBillingDocument.deleteMany({ where }), db.vendorBillingWorkReview.deleteMany({ where }),
      db.vendorWorkJob.deleteMany({ where }), db.vendor.delete({ where: { id: vendor.id } }), db.vehicle.delete({ where: { id: linkedVehicle.id } }),
    ]);
    await db.$disconnect();
  }
});

test("inventory purchases point to the exact stock record and expose missing purchase evidence", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  assertIsolatedAccountingPreview();
  const db = new PrismaClient(), tag = "stock-" + randomUUID().slice(0, 12);
  const manager = await db.user.findUniqueOrThrow({ where: { email: managerEmail } });
  const location = await db.location.findFirstOrThrow({ where: { organizationId } });
  const vehicle = await db.vehicle.create({ data: { organizationId, vehicleNumber: tag, make: "Fixture", model: tag } });
  const unit = await db.inventoryUnit.create({ data: { organizationId, vehicleId: vehicle.id, inventoryNumber: tag, financialAcquiredAt: issue,
    stageStartedAt: issue, ownerUserId: manager.id, locationId: location.id, targetAt: issue, nextAction: "Verify purchase" } });
  try {
    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    const login = await page.request.post("/api/auth/login", { data: { email: managerEmail, password: SHARED_DEVELOPMENT_PASSWORD } });
    expect(login.ok()).toBe(true);
    await page.goto(consolePath);
    await openAccountingSection(page, "Inventory purchases");
    await page.getByLabel("Find VIN, stock number, or vehicle").fill(tag);
    await page.getByRole("button", { name: "Find vehicle", exact: true }).click();
    const row = page.locator("article").filter({ hasText: tag });
    await expect(row).toContainText("Actual acquisition cost missing");
    await expect(row).toContainText("Purchase source not linked");
    await expect(row).toContainText("Title not ready");
    await expect(row.getByRole("link", { name: "Review stock record" })).toHaveAttribute("href", "/vehicles/inventory/units?inventoryUnitId=" + unit.id);
    await expect(row.getByRole("link", { name: "Open intake & costs" })).toHaveAttribute("href", "/vehicles/" + vehicle.id + "/intake");
    const historical = await page.request.get(api + "?section=inventory-purchases&month=2026-08&q=" + tag);
    expect(historical.ok(), await historical.text()).toBe(true);
    expect((await historical.json()).units).toHaveLength(0);
  } finally {
    await db.inventoryUnit.delete({ where: { id: unit.id } });
    await db.vehicle.delete({ where: { id: vehicle.id } });
    await db.$disconnect();
  }
});
