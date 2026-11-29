import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import type { ShadowView } from "@/lib/accounting-console/shadow-journal";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";

test("vendor bill produces one source-linked draft and review catches a changed source", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.hostname !== "127.0.0.1" || url.port !== "55439" || url.pathname !== "/accounting_preview") throw new Error("Isolated accounting database required.");
  page.setDefaultTimeout(12_000);
  const db = new PrismaClient();
  const manager = "morgan.manager@local.test", staff = "alex.advisor@local.test";
  const staffUser = await db.user.findUniqueOrThrow({ where: { email: staff }, select: { id: true } });
  const duty = await db.duty.findUniqueOrThrow({ where: { name: "Accounting bookkeeping" }, select: { id: true } });
  const key = { userId: staffUser.id, dutyId: duty.id };
  const prior = await db.userDuty.findUnique({ where: { userId_dutyId: key } });
  await db.userDuty.upsert({ where: { userId_dutyId: key }, create: key, update: {} });
  const reviewer = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL });
  const organizationId = "org-time-motor-sales", vendorId = "journal-" + randomUUID();
  const date = new Date("2026-11-15"), id = vendorId + "-bill", taxed = vendorId + "-taxed";
  const title = "Synthetic vendor bill " + id.slice(-14);
  const api = "/api/accounting-console";
  try {
    await db.vendor.create({ data: { id: vendorId, organizationId, vendorNumber: vendorId, name: vendorId, normalizedName: vendorId, category: "RECON_REPAIR_VENDOR" } });
    await db.vendorBillingDocument.createMany({ data: [id, taxed].map(docId => ({
      organizationId, vendorId, direction: "PAYABLE", title: docId === id ? title : title + " taxed", status: "POSTED", createdById: staffUser.id,
      id: docId, number: docId, normalizedNumber: docId, amountCents: 7051, taxCents: docId === taxed ? 500 : 0, issueDate: date, dueDate: date, sourceReference: docId
    })) });
    await page.context().route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    for (const [context, email] of [[page.context(), staff], [reviewer, manager]] as const) {
      expect((await context.request.post("/api/auth/login", { data: { email, password: SHARED_DEVELOPMENT_PASSWORD } })).ok()).toBe(true);
    }
    const read = async () => await (await reviewer.request.get(api + "?section=ledger")).json() as ShadowView;
    const command = (body: object) => reviewer.request.post(api, { data: body });
    const vendorDraft = { action: "SHADOW_VENDOR_DRAFT", documentId: id, requestKey: randomUUID(), offset: "5100", sourceVersion: 1, noPriorManualJournal: true };
    const queue = (await read()).vendorQueue.sources;
    expect(queue.some(item => item.id === id)).toBe(true);
    expect(queue.some(item => item.id === taxed)).toBe(false);
    expect((await command({ ...vendorDraft, documentId: taxed })).status()).toBe(409);
    expect((await command({ ...vendorDraft, noPriorManualJournal: false })).status()).toBe(400);
    await page.goto("/legal-accounting/accounting");
    await page.getByRole("button", { name: "Shadow ledger", exact: true }).click();
    await page.getByRole("combobox", { name: "Eligible vendor invoice", exact: true }).selectOption(id);
    await page.getByRole("combobox", { name: "Vendor offset account", exact: true }).selectOption("5100");
    await page.getByLabel("No manual shadow journal already covers this invoice").check();
    await page.getByRole("button", { name: "Save vendor journal draft", exact: true }).click();
    const row = page.locator("article").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    await expect(row.getByRole("link", { name: "Open source vendor" })).toHaveAttribute("href", "/customers/vendors/" + vendorId);
    const first = (await read()).entries.find(entry => entry.vendorSource?.documentId === id)!;
    expect(first.status).toBe("DRAFT");
    expect((await command(vendorDraft)).status()).toBe(409);
    await db.vendorBillingDocument.update({ where: { id }, data: { status: "DISPUTED", version: { increment: 1 } } });
    const stale = await command({ action: "SHADOW_POST", id: first.id });
    expect(stale.status()).toBe(409);
    expect((await stale.json()).error).toContain("invoice changed");
    expect((await command({ action: "SHADOW_DISCARD", id: first.id })).ok()).toBe(true);
    await db.vendorBillingDocument.update({ where: { id }, data: { status: "POSTED", version: { increment: 1 } } });
    const older = await page.request.post(api, { data: { ...vendorDraft, requestKey: randomUUID() } });
    expect(older.status()).toBe(409);
    expect((await older.json()).error).toContain("changed since it was selected");
    const retry = await page.request.post(api, { data: { ...vendorDraft, requestKey: randomUUID(), sourceVersion: 3 } });
    expect(retry.ok(), await retry.text()).toBe(true);
    const replacement = (await retry.json()).id;
    const posted = await command({ action: "SHADOW_POST", id: replacement });
    expect(posted.ok(), await posted.text()).toBe(true);
    expect((await read()).entries.find(entry => entry.id === replacement)).toMatchObject({
      status: "POSTED", postingDate: "2026-11-15", vendorSource: { documentId: id },
      lines: [{ code: "5100", side: "DEBIT", cents: 7051 }, { code: "2000", side: "CREDIT", cents: 7051 }]
    });
  } finally {
    if (!prior) await db.userDuty.deleteMany({ where: key });
    await reviewer.close();
    await db.$disconnect();
  }
});
