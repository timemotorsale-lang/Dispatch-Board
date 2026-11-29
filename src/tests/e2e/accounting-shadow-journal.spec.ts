import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";
import type { ShadowView } from "@/lib/accounting-console/shadow-journal";

test("staff prepares, another reviewer posts, and correction preserves both journals", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(90000);
  page.setDefaultTimeout(12_000);
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (url.hostname !== "127.0.0.1" || url.port !== "55439" || url.pathname !== "/accounting_preview") throw new Error("Isolated accounting database required.");
  const db = new PrismaClient();
  const manager = "morgan.manager@local.test", staff = "alex.advisor@local.test";
  const staffUser = await db.user.findUniqueOrThrow({ where: { email: staff }, select: { id: true } });
  const duty = await db.duty.findUniqueOrThrow({ where: { name: "Accounting bookkeeping" }, select: { id: true } });
  const key = { userId: staffUser.id, dutyId: duty.id };
  const prior = await db.userDuty.findUnique({ where: { userId_dutyId: key } });
  await db.userDuty.upsert({ where: { userId_dutyId: key }, create: key, update: {} });
  const reviewer = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL });
  const api = "/api/accounting-console";
  const org = "org-time-motor-sales";
  const date = "2026-08-17", reversalDate = "2026-08-18";
  const description = "Synthetic repair bill " + randomUUID().slice(0, 8);
  const view = async (asOf: string) => {
    const response = await reviewer.request.get(api + "?section=ledger&asOf=" + asOf);
    expect(response.ok(), await response.text()).toBe(true);
    return await response.json() as ShadowView;
  };
  const debit = (ledger: ShadowView, code: string) => BigInt(ledger.trial.find(row => row.code === code)?.debits ?? "0");
  const credit = (ledger: ShadowView, code: string) => BigInt(ledger.trial.find(row => row.code === code)?.credits ?? "0");
  try {
    for (const context of [page.context(), reviewer]) await context.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    for (const [context, email] of [[page.context(), staff], [reviewer, manager]] as const) {
      const response = await context.request.post("/api/auth/login", { data: { email, password: SHARED_DEVELOPMENT_PASSWORD } });
      expect(response.ok(), await response.text()).toBe(true);
    }
    const priorDate = await view(date), nextDate = await view(reversalDate);
    await page.goto("/legal-accounting/accounting");
    await page.getByRole("button", { name: "Shadow ledger", exact: true }).click();
    await page.getByLabel("Journal date").fill(date);
    await page.getByLabel("Description", { exact: true }).fill(description);
    await page.getByLabel("Supporting reference").fill("Synthetic receipt " + description);
    await page.getByLabel("Account 1", { exact: true }).selectOption("5100");
    await page.getByLabel("Account 2", { exact: true }).selectOption("2000");
    await page.getByLabel("Amount 1 (USD)", { exact: true }).fill("55.10");
    await page.getByLabel("Amount 2 (USD)", { exact: true }).fill("55.00");
    await page.getByRole("button", { name: "Save journal draft" }).click();
    await expect(page.getByRole("region", { name: "Shadow ledger", exact: true }).getByRole("alert")).toHaveText(/equal debits and credits/);
    await page.getByLabel("Amount 2 (USD)", { exact: true }).fill("55.10");
    await page.route("**/api/accounting-console?section=ledger", route => route.fulfill({ status: 503, json: { error: "Failed refresh" } }), { times: 1 });
    await page.getByRole("button", { name: "Save journal draft" }).click();
    await expect(page.getByRole("region", { name: "Shadow ledger", exact: true }).getByRole("alert")).toHaveText(/Draft saved.*could not refresh/);
    await expect(page.getByLabel("Description", { exact: true })).toHaveValue("");
    await page.getByRole("button", { name: "Reload ledger" }).click();
    const current = page.locator("article").filter({ has: page.getByRole("heading", { name: description, exact: true }) });
    await expect(current.getByText("Awaiting review", { exact: true })).toBeVisible();
    const draftView = await view(date);
    expect(draftView.entries.filter(item => item.description === description)).toHaveLength(1);
    const entry = draftView.entries.find(item => item.description === description)!;
    expect(debit(draftView, "5100")).toBe(debit(priorDate, "5100"));
    expect((await page.request.post(api, { data: { action: "SHADOW_POST", id: entry.id } })).status()).toBe(403);
    const reviewPage = await reviewer.newPage();
    reviewPage.setDefaultTimeout(12_000);
    await reviewPage.goto("/legal-accounting/accounting");
    await reviewPage.getByRole("button", { name: "Shadow ledger", exact: true }).click();
    const row = reviewPage.locator("article").filter({ has: reviewPage.getByRole("heading", { name: description, exact: true }) });
    await row.getByRole("button", { name: "Post journal", exact: true }).click();
    await expect(row.getByText("Posted in shadow", { exact: true })).toBeVisible();
    const posted = await view(date);
    expect(debit(posted, "5100") - debit(priorDate, "5100")).toBe(BigInt(5510));
    expect(credit(posted, "2000") - credit(priorDate, "2000")).toBe(BigInt(5510));
    const periodTotal = (ledger: ShadowView) => BigInt(ledger.trial.find(item => item.code === "5100")?.periodDebits ?? "0");
    expect(periodTotal(posted) - periodTotal(priorDate)).toBe(BigInt(5510));
    await reviewPage.getByLabel("As-of date", { exact: true }).fill(date);
    await reviewPage.getByRole("button", { name: "View balances", exact: true }).click();
    const report = reviewPage.getByRole("region", { name: "Shadow financial report" });
    await expect(report.getByText(/Shadow journals only, through 2026-08-17/)).toBeVisible();
    const download = reviewPage.waitForEvent("download");
    await report.getByRole("button", { name: "Download shadow trial balance" }).click();
    const csv = await download;
    expect(csv.suggestedFilename()).toBe("shadow-trial-balance-2026-08-17.csv");
    const chunks: Buffer[] = [];
    for await (const chunk of await csv.createReadStream()) chunks.push(Buffer.from(chunk));
    const exported = Buffer.concat(chunks).toString("utf8");
    expect(exported).toContain('"Captured at (UTC)","Ledger revision","Shadow lock ID"');
    expect(exported).toContain('"Shadow unlocked at capture"');
    await expect(db.accountingShadowJournal.update({ where: { organizationId_id: { organizationId: org, id: entry.id } }, data: { description: "Should not change" } })).rejects.toThrow(/immutable/);
    await expect(db.$transaction(async tx => {
      const id = randomUUID();
      await tx.accountingShadowJournal.create({ data: { organizationId: org, id, requestKey: id, fingerprint: id, postingDate: new Date(reversalDate), description: "Invalid reversal fixture", reference: "Isolated fixture", createdBy: manager } });
      await tx.accountingShadowLine.createMany({ data: entry.lines.map((line, i) => ({ ...line, journalId: id, organizationId: org, position: i + 1 })) });
      await tx.accountingShadowJournal.update({ where: { organizationId_id: { organizationId: org, id } },
        data: { status: "POSTED", resolvedAt: new Date(), resolvedBy: manager, reversalOfId: entry.id } });
    })).rejects.toThrow(/offset every line/);
    await expect(db.$transaction(async tx => {
      const id = randomUUID();
      await tx.accountingShadowJournal.create({ data: { organizationId: org, id, requestKey: id, fingerprint: id, postingDate: new Date(date), description: "Invalid code fixture", reference: "Isolated fixture", createdBy: manager } });
      await tx.accountingShadowLine.create({ data: { organizationId: org, journalId: id, position: 1, code: "unknown", side: "DEBIT", cents: 1 } });
    })).rejects.toThrow(/AccountingShadowLine_code_check/);
    await row.getByRole("button", { name: "Reverse journal", exact: true }).click();
    await row.getByLabel("Reversal date").fill(reversalDate);
    await row.getByLabel("Reason").fill("Synthetic correction of duplicate source");
    await row.getByRole("button", { name: "Post reversal", exact: true }).click();
    await expect(row.getByText("Reversal recorded 2026-08-18 · after this cutoff", { exact: true })).toBeVisible();
    const corrected = await view(reversalDate);
    expect(debit(corrected, "5100") - debit(nextDate, "5100")).toBe(BigInt(5510));
    expect(credit(corrected, "5100") - credit(nextDate, "5100")).toBe(BigInt(5510));
    expect(credit(await view(date), "5100")).toBe(credit(priorDate, "5100"));
    const draft = { action: "SHADOW_DRAFT", requestKey: randomUUID(), postingDate: date, description: description + " replay",
      reference: "Synth reference", lines: [{ code: "5100", side: "DEBIT", amount: "0.01" }, { code: "2000", side: "CREDIT", amount: "0.01" }] };
    const first = await reviewer.request.post(api, { data: draft });
    expect(first.ok(), await first.text()).toBe(true);
    const firstBody = await first.json();
    const repeat = await reviewer.request.post(api, { data: draft });
    expect(repeat.ok(), await repeat.text()).toBe(true);
    expect(await repeat.json()).toEqual(firstBody);
    expect((await reviewer.request.post(api, { data: { ...draft, description: "Different journal" } })).status()).toBe(409);
    expect((await reviewer.request.post(api, { data: { action: "SHADOW_POST", id: firstBody.id } })).status()).toBe(403);
    expect((await reviewer.request.post(api, { data: { action: "SHADOW_DISCARD", id: firstBody.id } })).ok()).toBe(true);
  } finally {
    if (!prior) await db.userDuty.deleteMany({ where: key });
    await reviewer.close();
    await db.$disconnect();
  }
});
