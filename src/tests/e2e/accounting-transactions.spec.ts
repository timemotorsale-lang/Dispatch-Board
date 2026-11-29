import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { assertIsolatedAccountingPreview, openAccountingSection } from "./accounting-preview-fixture";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";

test("Transactions saves one journal and a different reviewer posts it", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(120_000);
  assertIsolatedAccountingPreview();
  const db = new PrismaClient();
  const reviewer = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL });
  const staff = "alex.advisor@local.test";
  const membership = {
    userId: (await db.user.findUniqueOrThrow({ where: { email: staff } })).id,
    dutyId: (await db.duty.findUniqueOrThrow({ where: { name: "Accounting bookkeeping" } })).id,
  };
  const where = { userId_dutyId: membership };
  const existing = await db.userDuty.findUnique({ where });
  await db.userDuty.upsert({ where, create: membership, update: {} });
  try {
    for (const [context, email] of [[page.context(), staff], [reviewer, "morgan.manager@local.test"]] as const) {
      await context.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
      const login = await context.request.post("/api/auth/login", { data: { email, password: SHARED_DEVELOPMENT_PASSWORD } });
      expect(login.ok()).toBe(true);
    }
    await page.goto("/legal-accounting/accounting");
    await openAccountingSection(page, "Transactions");
    await page.getByRole("button", { name: "Record cash expense", exact: true }).click();
    const form = page.getByRole("form", { name: "Record cash expense" });
    const description = "Synthetic cash expense " + randomUUID();
    const reference = "Cash fixture " + randomUUID();
    const date = await form.getByLabel("Transaction date").inputValue();
    await form.getByLabel("Description").fill(description);
    await form.getByLabel("Unique receipt reference").fill(reference);
    await form.getByLabel("Amount (USD)").fill("600.00");
    await form.getByLabel("Category").selectOption("5100");
    await form.getByRole("button", { name: "Save transaction for review" }).click();
    const list = page.getByRole("region", { name: "Cash transaction history" });
    const row = list.locator("article").filter({ hasText: description });
    await expect(row.getByText("Awaiting review")).toBeVisible();
    const payload = { action: "SHADOW_TRANSACTION", kind: "CASH_EXPENSE", category: "5100", amount: "600", postingDate: date, description, reference };
    const api = "/api/accounting-console";
    const saved = await page.request.post(api, { data: { ...payload, reference: reference.toUpperCase() } });
    expect(saved.ok()).toBe(true);
    const { id } = await saved.json();
    expect((await page.request.post(api, { data: { ...payload, amount: "601" } })).status()).toBe(409);
    expect((await page.request.post(api, { data: { action: "SHADOW_POST", id } })).status()).toBe(403);
    await page.reload();
    await openAccountingSection(page, "Transactions");
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: "View journal entry" }).click();
    const review = page.getByRole("region", { name: "Journal review" });
    await expect(review.locator("article")).toHaveCount(1);
    await expect(review.getByRole("heading", { name: description })).toBeVisible();
    await expect(review.getByText("Repair and parts expense", { exact: false })).toBeVisible();
    await expect(review.getByText("Cash and bank", { exact: false })).toBeVisible();
    await expect(review.getByText("Another reviewer must post your draft.")).toBeVisible();
    const reviewPage = await reviewer.newPage();
    await reviewPage.goto("/legal-accounting/accounting");
    await openAccountingSection(reviewPage, "Transactions");
    await reviewPage.locator("article").filter({ hasText: description }).getByRole("button", { name: "View journal entry" }).click();
    await reviewPage.getByRole("button", { name: "Approve and post transaction" }).click();
    await expect(reviewPage.getByText("Posted in shadow", { exact: true })).toBeVisible();
    await openAccountingSection(page, "Transactions");
    await expect(row.getByText("Posted in preview")).toBeVisible();
  } finally {
    await reviewer.close();
    if (!existing) await db.userDuty.delete({ where });
    await db.$disconnect();
  }
});
