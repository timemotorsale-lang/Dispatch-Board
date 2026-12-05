import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PDFDocument } from "pdf-lib";

const isolated = process.env.PLAYWRIGHT_VENDOR_PROFILE_ISOLATED === "1";
test.skip(!isolated, "Requires the isolated vendor profile preview.");

test("shows the right landing page, preserves billing links, and saves vendor records", async ({ page }) => {
  test.setTimeout(120000);
  const url = new URL(process.env.DATABASE_URL!);
  if (url.hostname !== "127.0.0.1" || url.port !== "55446" || url.pathname !== "/vendor_profile_review") {
    throw new Error("Isolated database required.");
  }
  const db = new PrismaClient();
  const tag = "VENDOR-PROFILE-" + randomUUID().slice(0, 8);
  const organizationId = "org-time-motor-sales";
  const ids: string[] = [];
  try {
    const prepaid = await db.vendor.create({ data: { organizationId, vendorNumber: tag, name: "Synthetic subscription vendor", normalizedName: tag, category: "SOFTWARE_TECHNOLOGY" } });
    ids.push(prepaid.id);
    const repair = await db.vendor.create({ data: { organizationId, vendorNumber: tag + "-R", name: "Synthetic collision and glass vendor", normalizedName: tag + "-R", category: "GLASS_VENDOR" } });
    ids.push(repair.id);
    await db.vendorNote.create({ data: { organizationId, vendorId: prepaid.id, body: "Historical vendor comment" } });
    const path = "/customers/vendors/" + prepaid.id;
    const protectedPath = "/api/vendors/" + prepaid.id + "/protected-notes";
    await page.context().route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    expect((await page.request.post("/api/vendors/" + prepaid.id + "/notes", { data: { body: "Denied", kind: "EMAIL" } })).status()).toBe(401);
    expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);
    await page.goto(path);
    await expect(page.getByRole("heading", { name: prepaid.name })).toBeVisible();
    const billing = page.getByRole("link", { name: "Billing", exact: true });
    await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Vendor billing and agreements" })).toHaveCount(0);
    await expect(page.getByText("Jobs & invoice batches", { exact: true })).toHaveCount(0);

    await billing.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(path + "/billing");
    await expect(page.getByLabel("New vendor billing action")).toBeVisible();
    await page.getByRole("link", { name: "Set follow-up task" }).click();
    await expect(page.getByLabel("Task title")).toBeFocused();
    await page.getByRole("link", { name: "Back to overview" }).click();
    await expect(page).toHaveURL(path);
    await page.getByRole("navigation", { name: "Vendor pages" }).getByRole("link", { name: "Activity" }).click();

    await page.getByRole("button", { name: "Log communication" }).click();
    await page.getByLabel("Communication type").selectOption("PHONE");
    await page.getByLabel("Communication summary (internal only)", { exact: true }).fill("Confirmed the device activation date.");
    await page.getByRole("button", { name: "Save communication" }).click();
    await expect(page.getByText("Confirmed the device activation date.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Log communication" })).toBeFocused();
    await page.getByRole("button", { name: "Add comment" }).click();
    await page.getByRole("textbox", { name: "Internal comment", exact: true }).fill("Check the next renewal.");
    await page.getByRole("button", { name: "Save comment" }).click();
    await expect(page.getByText("Check the next renewal.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add comment" })).toBeFocused();

    await page.getByRole("link", { name: "Documents", exact: true }).click();
    await page.getByRole("button", { name: "Upload file", exact: true }).click();
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Synthetic service agreement");
    await page.getByLabel("Choose vendor document").setInputFiles({ name: "sample-agreement.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) });
    await page.getByLabel("Document type").selectOption("CONTRACT");
    await page.getByRole("button", { name: "Upload file", exact: true }).last().click();
    await expect(page.getByRole("link", { name: "View sample-agreement.pdf" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Upload file" })).toBeFocused();
    await page.reload();
    const download = await page.getByRole("link", { name: "Download sample-agreement.pdf" }).getAttribute("href");
    expect((await page.request.get(download!)).ok()).toBe(true);
    await page.getByRole("navigation", { name: "Vendor pages" }).getByRole("link", { name: "Activity" }).click();
    await expect(page.getByText("Confirmed the device activation date.")).toBeVisible();
    await expect(page.getByText("Check the next renewal.")).toBeVisible();
    await expect(page.getByText("Historical vendor comment")).toBeVisible();
    expect(await db.vendorNote.findMany({ where: { vendorId: prepaid.id }, select: { kind: true } })).toEqual(expect.arrayContaining([{ kind: "PHONE" }, { kind: "COMMENT" }]));

    await page.goto("/customers/vendors/" + repair.id);
    await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
    await expect(page.getByLabel("Active vendor work batch")).toHaveCount(0);
    await billing.click();
    await expect(page.getByLabel("Active vendor work batch")).toBeHidden();
    await page.getByText("Jobs & invoice batches", { exact: true }).first().click();
    await expect(page.getByLabel("Active vendor work batch")).toBeVisible();

    await page.goto("/customers/vendors/" + repair.id + "?purchaseAction=receive");
    await expect(page.getByRole("dialog", { name: "Receive vendor bill" })).toBeVisible();
    await page.getByRole("dialog", { name: "Receive vendor bill" }).getByRole("button", { name: "Close", exact: true }).click();
    await expect(page).toHaveURL(/\/billing\?purchaseAction=receive/);
    await page.getByRole("link", { name: "Back to overview" }).click();
    const protectedNotes = page.getByRole("button", { name: "Protected notes" });
    await expect(protectedNotes).toBeVisible();
    await protectedNotes.click();
    await expect(page.getByLabel("Protected access code")).toBeVisible();
    const denied = await page.request.post(protectedPath, { data: { accessCode: "incorrect-test-password" } });
    expect(denied.ok()).toBe(false);
    expect(await denied.json()).not.toHaveProperty("notes");
    await page.getByRole("button", { name: "Close protected drawer" }).click();
    await expect(protectedNotes).toBeFocused();
    await protectedNotes.click();
    await expect(page.getByLabel("Protected access code")).toBeVisible();
    await page.getByRole("button", { name: "Close protected drawer" }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/customers/vendors/" + repair.id);
    await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
    await expect(billing).toBeVisible();
    await expect(page.getByRole("link", { name: "Documents", exact: true })).toBeVisible();
    expect(await page.locator(".vendor-profile-shell").evaluate(el => el.scrollWidth <= el.clientWidth + 2)).toBe(true);
  } finally {
    await db.vendor.deleteMany({ where: { id: { in: ids }, organizationId } });
    await db.$disconnect();
  }
});

test("vendor profile server paths persist communications, documents and layout with role checks", async ({ request, playwright }) => {
  test.setTimeout(120000);
  const url = new URL(process.env.DATABASE_URL!);
  if (url.hostname !== "127.0.0.1" || url.port !== "55446" || url.pathname !== "/vendor_profile_review") {
    throw new Error("Isolated database required.");
  }
  const db = new PrismaClient();
  const organizationId = "org-time-motor-sales";
  const tag = "VENDOR-API-" + randomUUID().slice(0, 8);
  const ids: string[] = [];
  const staff = await playwright.request.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL });
  try {
    const base = { organizationId, status: "ACTIVE" as const };
    const prepaid = await db.vendor.create({ data: { ...base, vendorNumber: tag, name: tag, normalizedName: tag, category: "MARKETING_ADVERTISING" } });
    ids.push(prepaid.id);
    const repair = await db.vendor.create({ data: { ...base, vendorNumber: tag + "-BODY", name: tag + " body", normalizedName: tag + "-BODY", category: "BODY_PAINT_VENDOR" } });
    ids.push(repair.id);
    const api = "/api/vendors/" + prepaid.id;
    const reloaded = async () => (await request.get(api)).json();
    const patch = (billingExpandedByDefault: boolean | null) => ({ name: prepaid.name, category: prepaid.category, status: prepaid.status, billingExpandedByDefault });

    expect((await request.post(api + "/notes", { data: { body: "Unauthorized", kind: "PHONE" } })).status()).toBe(401);
    expect((await request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);
    expect((await staff.post("/api/auth/login", { data: { email: "casey.mechanic@local.test", password: "dispatch123!" } })).ok()).toBe(true);

    const legacy = await request.post(api + "/notes", { data: { body: "Old note client" } });
    expect(legacy.status()).toBe(201);
    expect(await legacy.json()).toMatchObject({ note: { kind: "COMMENT" } });
    expect((await staff.post(api + "/notes", { data: { body: "Invalid entry", kind: "PROTECTED" } })).status()).toBe(400);
    const call = await staff.post(api + "/notes", { data: { body: "Confirmed renewal.", kind: "PHONE" } });
    expect(call.status(), await call.text()).toBe(201);
    const saved = await call.json();
    expect(saved).toMatchObject({ note: { body: "Confirmed renewal.", kind: "PHONE" }, activity: { type: "NOTE_ADDED" } });
    expect(await db.vendorActivity.findUnique({ where: { id: saved.activity.id } })).toMatchObject({ vendorId: prepaid.id, metadata: { noteId: saved.note.id, kind: "PHONE" } });
    expect((await reloaded()).vendor.vendorNotes).toHaveLength(2);
    expect((await staff.patch(api, { data: patch(true) })).status()).toBe(403);
    expect((await reloaded()).vendor.billingExpandedByDefault).toBe(null);

    const getProfileHtml = async (vendorId: string, suffix = "") => {
      const response = await request.get("/customers/vendors/" + vendorId + suffix);
      expect(response.status()).toBe(200);
      return await response.text();
    };
    const billingPanel = /<section id="vendor-billing"/;
    const initial = await getProfileHtml(prepaid.id);
    const repairOverview = await getProfileHtml(repair.id);
    for (const html of [initial, repairOverview]) {
      expect(html).toContain("Recent activity");
      expect(html).not.toMatch(billingPanel);
      expect(html).not.toContain("Active vendor work batch");
    }
    expect(initial).toContain('/customers/vendors/' + prepaid.id + '/billing"');
    expect(await getProfileHtml(prepaid.id, "/activity")).toContain("Communications &amp; comments");
    expect(await getProfileHtml(prepaid.id, "/documents")).toContain("vendor-document-list");
    expect(await getProfileHtml(prepaid.id, "/details")).toContain("Vendor Details");
    expect(await getProfileHtml(repair.id, "/billing")).toMatch(billingPanel);
    const oldBillingLink = await request.get("/customers/vendors/" + prepaid.id + "?purchaseAction=receive", { maxRedirects: 0 });
    const billingDestination = "/customers/vendors/" + prepaid.id + "/billing?purchaseAction=receive";
    if (oldBillingLink.status() === 307) {
      expect(oldBillingLink.headers().location).toContain(billingDestination);
    } else {
      // App Router can emit a browser redirect after the layout has started streaming.
      expect(oldBillingLink.status()).toBe(200);
      const redirectTag = (await oldBillingLink.text()).match(/<meta[^>]*http-equiv="refresh"[^>]*>/i)?.[0];
      expect(redirectTag).toContain(billingDestination);
    }
    expect(await getProfileHtml(prepaid.id, "/billing?purchaseAction=receive")).toMatch(billingPanel);
    const manager = await db.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
    const draft = await db.vendorBillingDocument.create({ data: {
      organizationId, vendorId: prepaid.id, direction: "PAYABLE", number: tag, normalizedNumber: tag,
      title: "Existing unposted test draft", issueDate: new Date("2026-12-01"), dueDate: new Date("2026-12-04"),
      amountCents: 1200, sourceReference: "Synthetic test fixture", createdById: manager.id
    } });
    expect(await (await request.get(api + "/billing")).json()).toMatchObject({ summary: { draftCount: 1, payableCents: 0 } });
    expect(await getProfileHtml(prepaid.id, "/billing?purchaseAction=review&billId=" + draft.id)).toMatch(billingPanel);

    expect((await request.patch(api, { data: patch(true) })).status()).toBe(200);
    expect((await reloaded()).vendor.billingExpandedByDefault).toBe(true);
    expect(await getProfileHtml(prepaid.id)).not.toMatch(billingPanel);
    expect((await request.patch(api, { data: patch(null) })).status()).toBe(200);
    expect(await getProfileHtml(prepaid.id)).not.toMatch(billingPanel);

    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Synthetic agreement");
    const uploaded = await staff.post(api + "/documents", { multipart: {
      documentType: "CONTRACT", title: "Review agreement", notes: "Renewal reference",
      file: { name: "contract.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) }
    } });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const { document } = await uploaded.json();
    expect((await reloaded()).vendor.documents[0]).toMatchObject({ id: document.id, title: "Review agreement", documentType: "CONTRACT" });
    expect((await request.get(document.downloadHref)).headers()["content-type"]).toContain("application/pdf");
    expect((await request.post(api + "/protected-notes", { data: { accessCode: "incorrect-test-password" } })).ok()).toBe(false);
  } finally {
    await staff.dispose();
    await db.vendorBillingDocument.deleteMany({ where: { vendorId: { in: ids }, organizationId } });
    await db.vendor.deleteMany({ where: { id: { in: ids }, organizationId } });
    await db.$disconnect();
  }
});
