import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";
import type { AccountingView } from "@/lib/accounting-console/types";
import { assertIsolatedAccountingPreview, openAccountingSection } from "./accounting-preview-fixture";

test("December review assistant stages evidence but cannot save a match or allocation", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(120000);
  assertIsolatedAccountingPreview();
  const organizationId = "org-time-motor-sales";
  const base = "/api/accounting-console";
  const endpoint = base + "/review-assistant";
  const accountName = "Synthetic assistant " + randomUUID().slice(0, 8);
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  const login = await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: SHARED_DEVELOPMENT_PASSWORD } });
  expect(login.ok()).toBe(true);
  const read = async () => await (await page.request.get(base)).json() as AccountingView;
  async function command(fields: object) {
    const response = await page.request.post(base, { data: { ...fields, revision: (await read()).revision } });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await command({ action: "ADD_ACCOUNT", kind: "BANK", name: accountName });
  const accountId = (await read()).accounts.find(row => row.name === accountName)!.id;
  const month = { accountId, action: "IMPORT", from: "2025-12-01", to: "2025-12-31", opening: "0" };
  const supply = "Assistant hardware " + accountName.split(" ").at(-1);
  await command({ ...month, kind: "BANK", label: "Assistant statement", ending: "-22.43",
    csv: "Date,Description,Amount\n2025-12-05,North Metro Supply,-10\n2025-12-15,Manheim auction,-5\n2025-12-16," + supply + ",-7.43" });
  await command({ ...month, kind: "WAVE", label: "Assistant Wave export", ending: "-20",
    csv: "Date,Description,Amount\n2025-12-05,North Metro Supplier,-10\n2025-12-06,Other description,-10" });
  await command({ action: "ADD_RULE", contains: supply, account: "Shop supplies" });
  const view = await read();
  const row = view.rows.find(item => item.accountId === accountId && item.description === "North Metro Supply")!;
  const auction = view.rows.find(item => item.accountId === accountId && item.description === "Manheim auction")!;
  const bank = view.batches.find(item => item.accountId === accountId && item.kind === "BANK")!;
  const wave = view.batches.find(item => item.accountId === accountId && item.kind === "WAVE")!;
  await page.goto("/legal-accounting/accounting");
  await openAccountingSection(page, "Bank & card accounts");
  await page.getByRole("article", { name: accountName }).getByRole("button", { name: "Continue reconciliation", exact: true }).click();
  await page.getByRole("checkbox", { name: /North Metro Supply.*10/ }).check();
  await page.getByRole("button", { name: "Compare possible matches" }).click();
  await expect(page.getByText(/suggestions use the console’s evidence rules/i)).toBeVisible();
  const candidates = page.getByRole("button", { name: "Use in match review" });
  await expect(candidates).toHaveCount(2);
  await candidates.first().click();
  await expect(page.getByText(/Selection prepared/)).toBeVisible();
  expect((await read()).matches.some(match => match.bankIds.includes(row.id))).toBe(false);

  const db = new PrismaClient();
  try {
    const events = await db.enterpriseAuditEvent.findMany({ where: { organizationId, subjectId: row.id, domain: "ACCOUNTING_REVIEW_ASSISTANT" } });
    expect(events.map(item => item.eventType)).toEqual(expect.arrayContaining(["SUGGESTIONS_SHOWN", "CANDIDATE_STAGED"]));
  } finally { await db.$disconnect(); }
  await page.getByRole("button", { name: "Save match", exact: true }).click();
  await expect.poll(async () => (await read()).matches.some(match => match.bankIds.includes(row.id))).toBe(true);

  const stale = await page.request.post(endpoint, { data: { action: "suggest", task: "match", revision: view.revision, rowId: row.id, bankId: bank.id, waveId: wave.id } });
  expect(stale.status()).toBe(409);
  const abstain = await page.request.post(endpoint, { data: { action: "suggest", task: "allocation", revision: (await read()).revision, rowId: auction.id } });
  expect(await abstain.json()).toMatchObject({ candidates: [], notice: expect.stringContaining("vehicle") });
  await openAccountingSection(page, "Allocations");
  const supplyRow = view.rows.find(item => item.accountId === accountId && item.description === supply)!;
  await page.getByLabel("Source transaction").selectOption(supplyRow.id);
  await page.getByRole("button", { name: "Suggest an account" }).click();
  const assisted = page.getByRole("region", { name: "Allocation suggestions" });
  await expect(assisted).toContainText("An approved recurring rule applies.");
  await assisted.getByRole("button", { name: "Use on first line" }).click();
  await expect(page.getByRole("region", { name: "Allocation desk" }).getByLabel("Ledger account", { exact: true })).toHaveValue("Shop supplies");
  expect((await read()).allocations.some(item => item.rowId === supplyRow.id)).toBe(false);
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect.poll(async () => (await read()).allocations.find(item => item.rowId === supplyRow.id)?.status).toBe("DRAFT");
  const denied = await browser.newContext();
  try { expect((await denied.request.post(endpoint, { data: { action: "suggest" } })).status()).toBe(401); }
  finally { await denied.close(); }
  await openAccountingSection(page, "Month-end");
  await page.getByLabel("Month to close").fill("2025-12");
  await page.getByText("Close Assistant · What needs attention?", { exact: true }).click();
  await expect(page.getByRole("link", { name: "Money owed to us", exact: true })).toHaveAttribute("href", "#close-review-receivables");
  await expect(page.locator("details[open]").filter({ hasText: "Close Assistant" })).toContainText(accountName);
});
