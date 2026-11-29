import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { expect, test } from "@playwright/test";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";
import { assertIsolatedAccountingPreview, openAccountingSection } from "./accounting-preview-fixture";

const manager = "morgan.manager@local.test";
const organizationId = "org-time-motor-sales";
const endpoint = "/api/accounting-console/receipts";

test("staff review and attach a receipt without creating another transaction", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(150000);
  assertIsolatedAccountingPreview();
  const db = new PrismaClient();
  const id = "receipt-vendor-" + randomUUID(), date = "2026-04-16", amount = 4731599;
  let receiptId: string | undefined;
  try {
    const user = await db.user.findUniqueOrThrow({ where: { email: manager }, select: { id: true } });
    await db.vendor.create({ data: { organizationId, id, vendorNumber: id, name: "Receipt proof vendor", normalizedName: id, category: "RECON_REPAIR_VENDOR" } });
    await db.vendorBillingDocument.create({ data: { organizationId, id, vendorId: id, direction: "PAYABLE", status: "POSTED", kind: "INVOICE",
      number: id, normalizedNumber: id, sourceReference: id, title: "Receipt proof bill", issueDate: new Date(date), dueDate: new Date(date), amountCents: amount, createdById: user.id } });
    const before = await db.accountingConsolePilot.findUnique({ where: { organizationId }, select: { revision: true } });
    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    const login = await page.request.post("/api/auth/login", { data: { email: manager, password: SHARED_DEVELOPMENT_PASSWORD } });
    expect(login.ok()).toBe(true);
    const invalid = await page.request.post(endpoint + "?upload=bad.pdf", { headers: { "content-type": "application/octet-stream" }, data: Buffer.from("<html>not evidence</html>") });
    expect(invalid.status()).toBe(415);
    await page.goto("/legal-accounting/accounting");
    await openAccountingSection(page, "Receipt inbox");
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage().drawText("Merchant: Receipt proof vendor\nDate: " + date + "\nTotal: $47315.99\n" + id, { x: 60, y: 650, font, size: 12, lineHeight: 17 });
    const contents = Buffer.from(await pdf.save({ useObjectStreams: false }));
    const filename = id + ".pdf";
    const upload = page.waitForResponse(response => response.url().includes("?upload=") && response.request().method() === "POST");
    await page.getByLabel("Upload receipt").setInputFiles({ name: filename, mimeType: "application/pdf", buffer: contents });
    const response = await upload;
    expect(response.ok()).toBe(true);
    receiptId = (await response.json()).receipt.id;
    await page.getByRole("button", { name: "Read receipt details" }).click();
    await expect(page.getByLabel("Merchant", { exact: true })).toHaveValue("Receipt proof vendor", { timeout: 30000 });
    await expect(page.getByLabel("Receipt date")).toHaveValue(date);
    await expect(page.getByLabel("Total ($)")).toHaveValue("47315.99");
    await page.getByRole("button", { name: "Find existing records" }).click();
    const match = page.getByRole("radio", { name: /Receipt proof vendor/ });
    await expect(match).toBeVisible();
    await expect(page.getByRole("button", { name: "Attach to selected record" })).toBeDisabled();
    const invalidTarget = await page.request.post(endpoint, { data: {
      action: "attach", id: receiptId, merchant: "Receipt proof vendor", date, amount: "47315.99", targetKind: "bill", targetId: "fake-bill",
    } });
    expect(invalidTarget.status()).toBe(409);
    await match.check();
    await page.getByRole("button", { name: "Attach to selected record" }).click();
    await expect(page.getByText("Receipt attached. No transaction or journal entry was created.")).toBeVisible();

    await page.reload();
    await openAccountingSection(page, "Receipt inbox");
    await page.getByRole("button", { name: "Attached", exact: true }).click();
    await expect(page.getByText("Receipt proof vendor", { exact: true })).toBeVisible();
    const original = await page.request.get(endpoint + "?original=" + receiptId);
    expect(original.headers()["content-disposition"]).toContain(filename);
    expect(await original.body()).toEqual(contents);
    const guest = await browser.newContext();
    try { expect((await guest.request.get(endpoint + "?original=" + receiptId)).status()).toBe(401); }
    finally { await guest.close(); }
    const index = await page.request.get(endpoint + "?kind=bill&target=" + id);
    expect(await index.json()).toMatchObject({ receipts: [{ id: receiptId, targetId: id }] });
    const duplicate = await page.request.post(endpoint + "?upload=another.pdf", { headers: { "content-type": "application/octet-stream" }, data: contents });
    expect(await duplicate.json()).toMatchObject({ duplicate: true, receipt: { id: receiptId } });
    expect(await db.accountingConsolePilot.findUnique({ where: { organizationId }, select: { revision: true } })).toEqual(before);
  } finally {
    if (receiptId) await db.$executeRaw`DELETE FROM "AccountingReceiptEvidence" WHERE "organizationId" = ${organizationId} AND "id" = ${receiptId}::uuid`;
    await db.vendorBillingDocument.deleteMany({ where: { organizationId, id } });
    await db.vendor.deleteMany({ where: { organizationId, id } });
    await db.$disconnect();
  }
});

test("sold deals with no recorded activity remain unverified in the Sales worklist", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(120000);
  assertIsolatedAccountingPreview();
  const db = new PrismaClient(), id = randomUUID(), reference = "Preview sale " + id, packetId = "packet-" + id, jacketId = "jacket-" + id;
  try {
    const user = await db.user.findUniqueOrThrow({ where: { email: manager }, select: { id: true } });
    await db.vehicle.create({ data: { organizationId, vehicleNumber: reference, make: "Synthetic" } });
    const draft = await db.dealDeskDraft.create({ data: { organizationId, id, ownerUserId: user.id, customerName: "Synthetic worklist sale", pathway: "retail-sale",
      vehicleReference: reference, status: "SOLD", snapshot: {},
      statusHistory: [{ from: "IN_PROGRESS", to: "SOLD", at: "2025-12-03T18:00:00.000Z" }] } });
    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    const login = await page.request.post("/api/auth/login", { data: { email: manager, password: SHARED_DEVELOPMENT_PASSWORD } });
    expect(login.ok()).toBe(true);
    await page.goto("/legal-accounting/accounting");
    await openAccountingSection(page, "Invoices & balances");
    await page.getByLabel("Sold from").fill("2025-12-01");
    await page.getByLabel("Through", { exact: true }).fill("2025-12-31");
    await page.getByRole("button", { name: "Apply dates" }).click();
    const sale = page.getByRole("row", { name: /Synthetic worklist sale/ });
    await expect(sale.getByRole("cell", { name: "Not recorded", exact: true })).toHaveCount(3);
    await expect(sale.getByRole("link", { name: "Open deal packet" })).toHaveAttribute("href", "/sales-documents?draftId=" + id);
    await openAccountingSection(page, "Funding & payouts");
    await page.getByLabel("From", { exact: true }).fill("2025-12-01");
    await page.getByLabel("Through", { exact: true }).fill("2025-12-31");
    await page.getByRole("button", { name: "Apply dates" }).click();
    await expect(page.getByRole("row", { name: /Synthetic worklist sale/ })).toContainText("Pending / not verified");
    await db.documentLibraryPacket.create({ data: { id: packetId, organizationId, ownerType: "DEAL", ownerId: id, ownerLabel: draft.customerName, packetType: "SALES", workflow: "SALES", title: "Synthetic worklist packet" } });
    await db.salesDocumentJacket.create({ data: { id: jacketId, organizationId, packetId, dealReference: id, dealNumber: String(draft.dealNumber), customerName: draft.customerName, vehicleReference: reference, pathway: draft.pathway, requirements: [], createdByUserId: user.id } });
    const base = { organizationId, packetId, actorUserId: user.id, subjectType: "DEAL", subjectId: id, note: "Synthetic worklist event", occurredAt: new Date("2025-12-10T18:00:00Z") };
    await db.documentLibraryAuditEvent.createMany({ data: [
      { ...base, action: "DEAL_FINANCIAL_RECORDED", idempotencyKey: id + "-agreed", metadata: { kind: "AGREED_AMOUNT", businessDate: "2025-12-03", amountCents: 900000 } },
      { ...base, action: "DEAL_FINANCIAL_RECORDED", idempotencyKey: id + "-paid", metadata: { kind: "PAYMENT", businessDate: "2025-12-10", amountCents: 500000 } },
      { ...base, action: "DEAL_FINANCIAL_RECORDED", idempotencyKey: id + "-refund", metadata: { kind: "REFUND", businessDate: "2026-01-02", amountCents: 100000 } },
      { ...base, action: "DEAL_MILESTONE_RECORDED", idempotencyKey: id + "-funding", metadata: { dimension: "FUNDING", state: "VERIFIED" } },
    ] });
    const result = await page.request.get("/api/accounting-console?section=sales&from=2025-12-01&to=2025-12-31");
    expect(result.ok(), await result.text()).toBe(true);
    const loaded = await result.json();
    expect(loaded.deals.find((deal: { id: string }) => deal.id === id)).toMatchObject({
      jacketId, funding: "VERIFIED", balances: { agreedCents: 900000, outstandingCents: 400000, netCents: 500000 },
    });
    expect(loaded.activity.filter((row: { jacketId: string }) => row.jacketId === jacketId)).toMatchObject([{ kind: "PAYMENT", cents: 500000 }]);
    await openAccountingSection(page, "Payments & refunds");
    await expect(page.getByRole("heading", { name: "Customer deposits" })).toBeVisible();
    await openAccountingSection(page, "Month-end");
    await page.getByLabel("Month to close").fill("2025-12");
    await page.getByRole("button", { name: "Review sales balances through cutoff" }).click();
    await expect(page.getByText("Showing 2025-12-01 through 2025-12-31.")).toBeVisible();
    await expect(page.getByRole("row", { name: /Synthetic worklist sale/ })).toContainText("$4,000.00");
    await page.getByRole("button", { name: "Back to close checklist" }).click();
    await expect(page.getByLabel("Month to close")).toHaveValue("2025-12");
  } finally {
    await db.documentLibraryAuditEvent.deleteMany({ where: { organizationId, packetId } });
    await db.salesDocumentJacket.deleteMany({ where: { organizationId, id: jacketId } });
    await db.documentLibraryPacket.deleteMany({ where: { organizationId, id: packetId } });
    await db.dealDeskDraft.deleteMany({ where: { organizationId, id } });
    await db.vehicle.deleteMany({ where: { organizationId, vehicleNumber: reference } });
    await db.$disconnect();
  }
});
