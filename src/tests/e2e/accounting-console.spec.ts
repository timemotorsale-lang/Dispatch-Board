import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";
import { assertIsolatedAccountingPreview, openAccountingSection } from "./accounting-preview-fixture";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";
import type { AccountingView } from "@/lib/accounting-console/types";

const base = "/api/accounting-console";
const consolePage = "/legal-accounting/accounting";
const manager = "morgan.manager@local.test";
const staff = "alex.advisor@local.test";
const unrelated = "casey.mechanic@local.test";

test("the accounting landing page has only its own responsive sidebar toggle", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  assertIsolatedAccountingPreview();
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  const signIn = await page.request.post("/api/auth/login", { data: { email: manager, password: SHARED_DEVELOPMENT_PASSWORD } });
  expect(signIn.ok()).toBe(true);
  await page.goto(consolePage);

  const toggle = page.getByRole("button", { name: "Toggle accounting sidebar", exact: true });
  const sidebar = page.getByRole("navigation", { name: "Accounting sections", exact: true });
  await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toHaveCount(0);
  const home = page.getByRole("link", { name: "Command Center Home", exact: true });
  await expect(home).toBeVisible();
  await expect(home).toHaveAttribute("href", "/command-center");
  const scrollBar = page.getByRole("slider", { name: "Scroll Accounting sections" });
  const viewportScroll = () => page.evaluate(() => document.scrollingElement?.scrollTop ?? 0);
  const sidebarScroll = () => sidebar.evaluate(nav => nav.scrollTop);
  async function dragSidebar() {
    await expect(scrollBar).toBeVisible();
    await scrollBar.press("Home");
    await expect.poll(sidebarScroll).toBe(0);
    await scrollBar.scrollIntoViewIfNeeded();
    const { x, y, width, height } = (await scrollBar.boundingBox())!;
    const thumb = await scrollBar.evaluate(input => parseFloat(input.style.getPropertyValue("--ac-nav-thumb-size")));
    expect(thumb).toBeGreaterThanOrEqual(34);
    expect(thumb).toBeLessThanOrEqual(68);
    expect(height - thumb).toBeGreaterThanOrEqual(65);
    const overview = (await sidebar.getByRole("button", { name: "Overview", exact: true }).boundingBox())!;
    expect(x).toBeGreaterThanOrEqual(overview.x + overview.width);
    const initialPageScroll = await viewportScroll();
    await page.mouse.move(x + width / 2, y + thumb / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + height - thumb / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(sidebarScroll).toBeGreaterThan(0);
    expect(await viewportScroll()).toBe(initialPageScroll);
    return initialPageScroll;
  }
  async function expectCompleteSidebar() {
    const categories = sidebar.locator("button[aria-label]");
    await expect(categories).toHaveCount(7);
    expect(await categories.evaluateAll(buttons => {
      const viewport = buttons[0]?.closest("nav")?.getBoundingClientRect();
      return Boolean(viewport && buttons.every(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.height > 0 && bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
      }));
    })).toBe(true);
    await expect(scrollBar).toHaveCount(0);
  }
  await expectCompleteSidebar();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle.locator("svg.lucide-menu")).toBeVisible();
  const id = await sidebar.getAttribute("id");
  expect(id).toBeTruthy();
  await expect(toggle).toHaveAttribute("aria-controls", id!);
  await expect(page.getByRole("heading", { name: "Get to work", exact: true })).toBeVisible();
  const quickActions = page.getByRole("region", { name: "Quick accounting actions" });
  await expect(quickActions.getByRole("button")).toHaveText(["Record a transaction", "Review bills", "Import statement", "Continue month-end"]);
  await expect(page.getByRole("region", { name: "Vendor money due" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Bank & card statements" })).toContainText("not live bank balances");
  await expect(page.getByRole("heading", { name: "Activity log" })).toBeHidden();
  await page.getByText("Evidence, imports & activity", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Activity log" })).toBeVisible();
  await page.getByText("Evidence, imports & activity", { exact: true }).click();
  await quickActions.getByRole("button", { name: "Record a transaction" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Transactions", exact: true })).toBeVisible();
  await openAccountingSection(page, "Overview");
  await page.getByRole("button", { name: "Preview profit & loss", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Profit & loss preview", exact: true })).toBeVisible();
  await openAccountingSection(page, "Overview");
  await openAccountingSection(page, "Month-end");
  await sidebar.getByRole("button", { name: "Banking", exact: true }).click();
  await expect(sidebar.getByRole("button", { name: "Close Center", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(sidebar.getByRole("button", { name: "Import statements", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Month-end", exact: true })).toBeHidden();
  await expect(sidebar.getByRole("button", { name: "Quarterly", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Historical backfill", exact: true })).toBeVisible();
  await page.reload();
  await expect(sidebar.getByRole("button", { name: "Banking", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("heading", { name: "Historical backfill", exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: "Close Center", exact: true }).click();
  await toggle.click();
  await expect(toggle.locator("svg.lucide-menu")).toBeVisible();
  await expectCompleteSidebar();
  await expect(sidebar).toBeVisible();
  const banking = sidebar.getByRole("button", { name: "Banking", exact: true });
  await expect(banking).toBeVisible();
  await expect(banking).toHaveAttribute("aria-expanded", "false");
  await expect(sidebar.getByRole("button", { name: "Month-end", exact: true })).toBeHidden();
  await banking.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Banking");
  await banking.focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tooltip")).toHaveText("Purchases");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await banking.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(sidebar.getByRole("button", { name: "Import statements", exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: "Close Center", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Historical backfill", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Month-end", exact: true })).toHaveAttribute("aria-current", "page");
  await sidebar.getByRole("button", { name: "Month-end", exact: true }).press("Escape");
  await expect(toggle).toBeFocused();
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Month-end", exact: true })).toBeHidden();

  await page.setViewportSize({ width: 1000, height: 420 });
  await expect.poll(() => page.evaluate(() => {
    const root = document.scrollingElement!;
    const style = getComputedStyle(root);
    return { width: style.scrollbarWidth, hasColor: style.scrollbarColor !== "auto", overflows: root.scrollHeight > root.clientHeight };
  })).toEqual({ width: "thin", hasColor: true, overflows: true });
  const initialPageScroll = await dragSidebar();
  const sidebarPosition = await scrollBar.inputValue();
  await page.evaluate(() => window.scrollBy(0, 120));
  await expect.poll(viewportScroll).toBeGreaterThan(initialPageScroll);
  await expect(scrollBar).toHaveValue(sidebarPosition);
  await scrollBar.focus();
  await scrollBar.press("Home");
  await expect.poll(() => sidebar.evaluate(nav => nav.scrollTop)).toBe(0);
  await sidebar.evaluate(nav => { nav.scrollTop = nav.scrollHeight; });
  await expect.poll(async () => Number(await scrollBar.inputValue())).toBeGreaterThan(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await dragSidebar();
  await page.setViewportSize({ width: 1280, height: 900 });

  await openAccountingSection(page, "Balance sheet preview");
  await expect(page.getByRole("heading", { name: "Balance sheet preview", exact: true })).toBeVisible();
  await expect(page.getByLabel("Journal date")).toHaveCount(0);
  await openAccountingSection(page, "Profit & loss preview");
  await expect(page.getByRole("heading", { name: "Profit & loss preview", exact: true })).toBeVisible();

  const phone = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL, viewport: { width: 390, height: 900 },
    isMobile: true, hasTouch: true, storageState: await page.context().storageState() });
  try {
    const mobile = await phone.newPage();
    await mobile.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    await mobile.goto(consolePage);
    const rail = mobile.getByRole("navigation", { name: "Accounting sections", exact: true });
    const mobileToggle = mobile.getByRole("button", { name: "Toggle accounting sidebar", exact: true });
    await expect(mobileToggle).toHaveAttribute("aria-expanded", "false");
    await expect(mobile.locator("[data-scrollbar-track]")).toBeVisible();
    await rail.getByRole("button", { name: "Purchases", exact: true }).tap();
    await expect(mobileToggle).toHaveAttribute("aria-expanded", "true");
    await expect(mobile.locator("[data-scrollbar-track]")).toBeVisible();
    await rail.getByRole("button", { name: "Vendor balances", exact: true }).tap();
    await expect(mobile.getByRole("heading", { name: "Vendor balances", exact: true })).toBeVisible();
    await expect(mobileToggle).toBeFocused();
    await expect(mobileToggle).toHaveAttribute("aria-expanded", "false");
    await expect(rail.getByRole("button", { name: "Purchases", exact: true })).toBeVisible();
    expect(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await phone.close();
  }

  await page.goto("/legal-accounting");
  await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toBeVisible();
  await expect(toggle).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarWidth)).toBe("auto");
});

test("Banking distinguishes two accounts and opens the selected December task", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  assertIsolatedAccountingPreview();
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  const signIn = await page.request.post("/api/auth/login", { data: { email: manager, password: SHARED_DEVELOPMENT_PASSWORD } });
  expect(signIn.ok()).toBe(true);
  const suffix = randomUUID().slice(0, 8);
  const operating = "Synthetic Wells Fargo operating " + suffix;
  const reserve = "Synthetic Wells Fargo reserve " + suffix;
  const read = async () => await (await page.request.get(base)).json() as AccountingView;
  const command = async (fields: object) => {
    const response = await page.request.post(base, { data: { ...fields, revision: (await read()).revision } });
    expect(response.ok(), await response.text()).toBe(true);
  };
  for (const name of [operating, reserve]) {
    await command({ action: "ADD_ACCOUNT", name, kind: "BANK" });
    const id = (await read()).accounts.find(account => account.name === name)!.id;
    await command({ action: "SET_ACCOUNT_INSTITUTION", accountId: id, institution: "WELLS_FARGO" });
  }
  const operatingId = (await read()).accounts.find(account => account.name === operating)!.id;
  for (const kind of ["BANK", "WAVE"]) await command({
    action: "IMPORT", accountId: operatingId, kind, label: kind + " December " + suffix,
    from: "2025-12-01", to: "2025-12-31", opening: "0", ending: "5", csv: "Date,Description,Amount\n2025-12-12,Test item,5"
  });

  await page.goto(consolePage);
  await openAccountingSection(page, "Bank & card accounts");
  const worklist = page.getByRole("region", { name: "Bank & card accounts" });
  await expect(worklist.getByLabel("Statement month")).toHaveValue("2025-12");
  const operatingRow = worklist.getByRole("article", { name: operating });
  const reserveRow = worklist.getByRole("article", { name: reserve });
  await operatingRow.getByRole("button", { name: "Edit account label" }).click();
  await operatingRow.getByLabel("Last four digits (optional)").fill("0244");
  await operatingRow.getByRole("button", { name: "Save account label" }).click();
  await expect(operatingRow.getByText("Bank · Wells Fargo · •••• 0244", { exact: true })).toBeVisible();
  expect((await read()).accounts.find(account => account.id === operatingId)?.last4).toBe("0244");
  await expect(reserveRow.getByText("Statement missing", { exact: true })).toBeVisible();
  await reserveRow.getByRole("button", { name: "Import statement", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Working account" }).locator("option:checked")).toHaveText(reserve);
  await expect(page.getByLabel("Period start")).toHaveValue("2025-12-01");
  await expect(page.getByLabel("Period end")).toHaveValue("2025-12-31");
  await openAccountingSection(page, "Bank & card accounts");
  await operatingRow.getByRole("button", { name: "Continue reconciliation", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Working account" })).toHaveValue(operatingId);
  await expect(page.getByRole("combobox", { name: "Bank statement", exact: true }).locator("option:checked")).toHaveText(/BANK December.*2025-12-01/);

  const decemberRows = (await read()).rows.filter(row => row.accountId === operatingId && row.date === "2025-12-12");
  const decemberBank = decemberRows.find(row => row.kind === "BANK")!;
  const decemberWave = decemberRows.find(row => row.kind === "WAVE")!;
  await command({ action: "SAVE_ALLOCATION", rowId: decemberBank.id, lines: [{ account: "Test category", amount: "5" }] });
  await command({ action: "MATCH", accountId: operatingId, bankIds: [decemberBank.id], bookIds: [decemberWave.id] });
  await command({
    action: "IMPORT", accountId: operatingId, kind: "BANK", label: "January synthetic " + suffix,
    from: "2026-01-01", to: "2026-01-31", opening: "5", ending: "12", csv: "Date,Description,Amount\n2026-01-12,January allocation control,7"
  });
  const january = (await read()).rows.find(row => row.accountId === operatingId && row.description === "January allocation control")!;
  await command({ action: "SAVE_ALLOCATION", rowId: january.id, lines: [{ account: "Test category", amount: "7" }] });
  await page.reload();
  await openAccountingSection(page, "Bank & card accounts");
  await operatingRow.getByRole("button", { name: "Review allocations", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Test item", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "January allocation control", exact: true })).toHaveCount(0);
});

test("Accounting Console imports, reconciles and signs off a Wave pilot without posting", async ({ page, browser }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(120_000);
  page.setDefaultTimeout(12_000);
  assertIsolatedAccountingPreview();
  const db = new PrismaClient();
  const bookkeeping = await db.duty.findUniqueOrThrow({ where: { name: "Accounting bookkeeping" }, select: { id: true } });
  const staffRecord = await db.user.findUniqueOrThrow({ where: { email: staff }, select: { id: true } });
  const key = { userId: staffRecord.id, dutyId: bookkeeping.id };
  const prior = await db.userDuty.findUnique({ where: { userId_dutyId: key } });
  await db.userDuty.upsert({ where: { userId_dutyId: key }, create: key, update: {} });
  const staffContext = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL });
  const unknownContext = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL });
  const login = async (context: typeof staffContext, email: string) => {
    const result = await context.request.post("/api/auth/login", { data: { email, password: SHARED_DEVELOPMENT_PASSWORD } });
    expect(result.ok(), await result.text()).toBe(true);
  };
  const label = "Synthetic operating " + randomUUID().slice(0, 8);
  try {
    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    await login(page.context(), manager);
    await login(staffContext, staff);
    await login(unknownContext, unrelated);
    expect((await unknownContext.request.get(base)).status()).toBe(403);
    expect((await page.request.post(base, { headers: { Origin: "https://unrelated.test" }, data: { action: "ADD_ACCOUNT" } })).status()).toBe(403);
    await page.goto("/legal-accounting");
    await page.getByRole("link", { name: "Open Accounting Console" }).click();
    await expect(page).toHaveURL(new RegExp(consolePage + "$"));
    await expect(page.getByRole("heading", { name: "Accounting Console", exact: true })).toBeVisible();
    await openAccountingSection(page, "Import statements");
    await page.getByLabel("Account name", { exact: true }).fill(label);
    await page.getByRole("button", { name: "Add account", exact: true }).click();
    const get = async () => {
      const response = await page.request.get(base);
      expect(response.ok(), await response.text()).toBe(true);
      return await response.json() as AccountingView;
    };
    await expect.poll(async () => (await get()).accounts.some(account => account.name === label)).toBe(true);
    const account = (await get()).accounts.find(account => account.name === label)!;
    const command = async (actor: typeof staffContext.request, action: string, fields: object, status = 200) => {
      const response = await actor.post(base, { data: { action, revision: (await get()).revision, accountId: account.id, ...fields } });
      expect(response.status(), await response.text()).toBe(status);
      return await response.json();
    };
    const from = "2026-11-01", to = "2026-11-30";
    const bankCsv = "Date,Description,Amount\n2026-11-05,Net merchant payout,97\n2026-11-07,Transfer out,-20\n2026-11-10,Supplies,-10";
    const waveCsv = "Date,Description,Amount\n2026-11-05,Sale gross,100\n2026-11-05,Processor fee,-3\n2026-11-07,Transfer out,-20";
    await openAccountingSection(page, "Import statements");
    const selectedAccount = page.getByRole("combobox", { name: "Working account" });
    await selectedAccount.selectOption(account.id);
    await page.getByLabel("Import label").fill("Bank November");
    await page.getByLabel("Period start").fill(from);
    await page.getByLabel("Period end").fill(to);
    await page.getByLabel("Opening balance (USD)").fill("100");
    await page.getByLabel("Ending balance (USD)").fill("167");
    await page.getByLabel("CSV contents").fill(bankCsv);
    await page.getByRole("button", { name: "Preview import", exact: true }).click();
    await expect(page.getByRole("region", { name: "Import preview", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Import evidence", exact: true }).click();
    await expect.poll(async () => (await get()).rows.filter(row => row.accountId === account.id).length).toBe(3);
    const bankInput = { kind: "BANK", label: "Proof of replay", from, to, opening: "100", ending: "167", csv: bankCsv };
    const revision = (await get()).revision;
    await command(staffContext.request, "IMPORT", bankInput);
    expect((await get()).revision).toBe(revision);

    const waveInput = { kind: "WAVE", label: "Wave November", from, to, opening: "100", ending: "177", csv: waveCsv };
    await command(staffContext.request, "IMPORT", waveInput);
    await command(staffContext.request, "IMPORT", { kind: "PROCESSOR", label: "Merchant statement", from, to,
      csv: "Date,Description,Gross,Fee,Net,Payout ID,Transaction ID\n2026-11-05,Merchant capture,100,3,97,PAY-123,TX-123" });

    let snapshot = await get();
    const bank = snapshot.batches.find(batch => batch.accountId === account.id && batch.kind === "BANK")!;
    const originalBook = snapshot.batches.find(batch => batch.accountId === account.id && batch.kind === "WAVE")!;
    const close = { bankBatchId: bank.id, waveBatchId: originalBook.id };
    await command(staffContext.request, "CLOSE", close, 403);
    const blocked = await command(page.request, "CLOSE", close, 409);
    expect(blocked.error).toContain("Match all posted statement rows");
    await page.reload();
    await selectedAccount.selectOption(account.id);
    await openAccountingSection(page, "Reconcile accounts");
    for (const name of ["Net merchant payout", "Sale gross", "Processor fee", "Merchant capture"]) {
      await page.getByRole("checkbox", { name: new RegExp(name) }).check();
    }
    await page.getByRole("button", { name: "Save match", exact: true }).click();
    await expect.poll(async () => (await get()).matches.filter(match => match.accountId === account.id).length).toBe(1);
    const transfer = snapshot.rows.filter(row => row.accountId === account.id && row.description === "Transfer out");
    await command(staffContext.request, "MATCH", { bankIds: transfer.filter(row => row.kind === "BANK").map(row => row.id), bookIds: transfer.filter(row => row.kind === "WAVE").map(row => row.id) });
    const destinationName = "Synthetic transfer destination";
    if (!(await get()).accounts.some(item => item.name === destinationName)) {
      await command(page.request, "ADD_ACCOUNT", { name: destinationName, kind: "CARD" });
    }
    const destination = (await get()).accounts.find(item => item.name === destinationName)!;
    const receipt = "Card payment " + label;
    await command(page.request, "IMPORT", { accountId: destination.id, kind: "BANK", label: receipt, from, to,
      opening: "0", ending: "20", csv: "Date,Description,Amount\n2026-11-08," + receipt + ",20" });
    const receivingRow = (await get()).rows.find(row => row.accountId === destination.id && row.description === receipt)!;
    await page.reload();
    await openAccountingSection(page, "Transfers");
    await page.getByRole("combobox", { name: "Money out", exact: true }).selectOption(transfer.find(row => row.kind === "BANK")!.id);
    await page.getByRole("combobox", { name: "Money in", exact: true }).selectOption(receivingRow.id);
    await page.getByLabel("Transfer evidence reference").fill("Synthetic paired statements");
    await page.getByRole("button", { name: "Link both sides", exact: true }).click();
    await expect(page.getByText("Both sides linked. Wave was not changed.", { exact: true })).toBeVisible();
    expect((await get()).transfers?.some(link => link.inId === receivingRow.id && !link.reopenedAt)).toBe(true);
    const spend = snapshot.rows.find(row => row.accountId === account.id && row.description === "Supplies")!;
    await command(staffContext.request, "SAVE_ALLOCATION", { rowId: spend.id, lines: [{ account: "Supplies", amount: "-10" }] });
    await command(staffContext.request, "SAVE_ALLOCATION", { rowId: spend.id, lines: [{ account: "Shop supplies", amount: "-7" }, { account: "Office supplies", amount: "-3" }] });
    const item = (await get()).allocations.find(allocation => allocation.rowId === spend.id)!;
    await command(staffContext.request, "APPROVE_ALLOCATION", { id: item.id }, 403);
    await command(page.request, "APPROVE_ALLOCATION", { id: item.id });
    const exported = await command(page.request, "EXPORT", { ids: [item.id] });
    expect(exported.csv).toContain("Shop supplies");
    expect((await command(page.request, "EXPORT", { ids: [item.id] })).exportId).toBe(exported.exportId);
    await command(staffContext.request, "IMPORT", { ...waveInput, ending: "167", csv: waveCsv + "\n2026-11-10,Manual adjustment " + exported.exportId + ",-10" });
    snapshot = await get();
    const posted = snapshot.rows.find(row => row.accountId === account.id && row.description.includes(exported.exportId))!;
    const waveBatchId = posted.batchIds[0];
    await command(page.request, "CONFIRM_EXPORT", { id: item.id, postedRowId: posted.id });
    await command(staffContext.request, "MATCH", { bankIds: [spend.id], bookIds: [posted.id] });
    await command(page.request, "CLOSE", { bankBatchId: bank.id, waveBatchId });
    expect((await get()).closes.find(period => period.accountId === account.id)).toMatchObject({ status: "CLOSED" });
    expect((await get()).events[0].detail).toContain("Wave was not locked or changed");
    await page.setViewportSize({ width: 390, height: 900 });
    await page.reload();
    await openAccountingSection(page, "Account sign-off");
    await selectedAccount.selectOption(account.id);
    const wavePicker = page.getByRole("combobox", { name: "Wave ledger", exact: true });
    await wavePicker.selectOption(waveBatchId);
    await expect(page.getByRole("heading", { name: "Close history", exact: true })).toBeVisible();
    await expect(page.getByText("This period is closed.", { exact: true })).toBeVisible();
    await openAccountingSection(page, "Month-end");
    await page.getByLabel("Month to close", { exact: true }).fill("2026-11");
    const signed = page.locator("article").filter({ has: page.getByRole("heading", { name: label, exact: true }) });
    await expect(signed.getByText("Signed off", { exact: true })).toBeVisible();
    await signed.getByRole("button", { name: "View sign-off" }).click();
    await expect(page.getByText("This period is closed.", { exact: true })).toBeVisible();
    await command(page.request, "SET_ACCOUNT_OPEN_DATE", { openedOn: "2026-10-15" });
    await page.reload();
    await openAccountingSection(page, "Month-end");
    await page.getByLabel("Month to close", { exact: true }).fill("2026-10");
    await signed.getByRole("button", { name: "Open imports" }).click();
    await expect(selectedAccount).toHaveValue(account.id);
    await expect(page.getByLabel("Period start")).toHaveValue("2026-10-15");
    await expect(page.getByLabel("Period end")).toHaveValue("2026-10-31");
    await page.reload();
    await expect(page.getByLabel("Period start")).toHaveValue("2026-10-15");
    await openAccountingSection(page, "Month-end");
    await expect(page.getByLabel("Month to close", { exact: true })).toHaveValue("2026-10");
    const firstPeriod = { label: "Opening month evidence", from: "2026-10-15", to: "2026-10-31", opening: "0", ending: "10", csv: "Date,Description,Amount\n2026-10-20,Opening cash,10" };
    await command(page.request, "IMPORT", { ...firstPeriod, kind: "BANK" });
    await command(page.request, "IMPORT", { ...firstPeriod, kind: "WAVE" });
    const firstRows = (await get()).rows.filter(row => row.accountId === account.id && row.date === "2026-10-20");
    await command(page.request, "MATCH", { bankIds: firstRows.filter(row => row.kind === "BANK").map(row => row.id), bookIds: firstRows.filter(row => row.kind === "WAVE").map(row => row.id) });
    const firstBank = firstRows.find(row => row.kind === "BANK")!.batchIds[0];
    const firstWave = firstRows.find(row => row.kind === "WAVE")!.batchIds[0];
    await page.reload();
    await signed.getByRole("button", { name: "Open close review" }).click();
    await page.reload();
    await expect(wavePicker).toHaveValue(firstWave);
    await expect(page.getByRole("combobox", { name: "Bank statement", exact: true })).toHaveValue(firstBank);
    await command(page.request, "IMPORT", { ...firstPeriod, label: "Alternate October report", kind: "WAVE", ending: "11", csv: firstPeriod.csv + "\n2026-10-21,Unexplained cash,1" });
    const alternateWave = (await get()).batches.find(batch => batch.accountId === account.id && batch.label === "Alternate October report")!.id;
    await page.reload();
    await expect(wavePicker.locator("option").filter({ hasText: "2026-11" })).toHaveCount(0);
    await wavePicker.selectOption(firstWave);
    await page.reload();
    await expect(wavePicker).toHaveValue(firstWave);
    await wavePicker.selectOption(alternateWave);
    await page.reload();
    await expect(wavePicker).toHaveValue(alternateWave);
    await expect(page.getByRole("button", { name: "Close period", exact: true })).toBeDisabled();
    await wavePicker.selectOption(firstWave);
    await page.getByRole("button", { name: "Close period", exact: true }).click();
    await expect(page.getByText("This period is closed.", { exact: true })).toBeVisible();
    await openAccountingSection(page, "Month-end");
    await expect(signed.getByText("Signed off", { exact: true })).toBeVisible();
    await openAccountingSection(page, "Vendor balances");
    await expect(page.getByText("They owe us", { exact: true })).toBeVisible();
    await expect(page.getByText("We owe them", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await command(page.request, "SET_ACCOUNT_OPEN_DATE", { openedOn: "" });
    await page.reload();
    await openAccountingSection(page, "Month-end");
    await expect(page.getByRole("heading", { name: "Historical backfill" })).toBeVisible();
    await page.getByRole("button", { name: "Open December 2025", exact: true }).click();
    await expect(page.getByLabel("Month to close", { exact: true })).toHaveValue("2025-12");
    await signed.getByRole("button", { name: "Open imports", exact: true }).click();
    await expect(page.getByLabel("Period start")).toHaveValue("2025-12-01");
    await expect(page.getByLabel("Period end")).toHaveValue("2025-12-31");
    await page.getByText("December 2025 opening evidence", { exact: true }).click();
    await page.getByLabel("Statement opening (USD)", { exact: true }).fill("70.50");
    await page.getByLabel("Wave opening (USD)", { exact: true }).fill("70.50");
    await page.getByLabel("Opening evidence reference", { exact: true }).fill("Synthetic November closing statement");
    await page.getByRole("button", { name: "Save reviewed opening evidence", exact: true }).click();
    await expect(page.getByText("December opening evidence saved.", { exact: true })).toBeVisible();
    expect((await get()).accounts.find(item => item.id === account.id)?.backfillOpening).toMatchObject({ on: "2025-12-01", bankCents: 7050, waveCents: 7050 });
  } finally {
    await staffContext.close();
    await unknownContext.close();
    if (!prior) await db.userDuty.deleteMany({ where: key });
    await db.$disconnect();
  }
});

test("vendor balances find an unpaid bill after more than a thousand paid bills", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  assertIsolatedAccountingPreview();
  const db = new PrismaClient();
  const organizationId = "org-time-motor-sales", vendorId = "synthetic-" + randomUUID();
  const paidDate = new Date("2026-01-01"), openDate = new Date("2026-02-01");
  try {
    const employee = await db.user.findUniqueOrThrow({ where: { email: manager }, select: { id: true } });
    await db.$transaction(async tx => {
      await tx.vendor.create({ data: { id: vendorId, organizationId, vendorNumber: vendorId, name: "Synthetic statement vendor", normalizedName: vendorId, category: "RECON_REPAIR_VENDOR" } });
      const ids = Array.from({ length: 1001 }, (_, index) => vendorId + "-" + index);
      const common = { organizationId, vendorId, direction: "PAYABLE", sourceReference: vendorId, title: "Synthetic bill", status: "POSTED", createdById: employee.id };
      await tx.vendorBillingDocument.createMany({ data: [...ids, vendorId + "-unpaid"].map((id, index) => ({
        ...common, id, number: id, normalizedNumber: id, amountCents: index < ids.length ? 100 : 12345,
        issueDate: index < ids.length ? paidDate : openDate, dueDate: index < ids.length ? paidDate : openDate
      })) });
      await tx.vendorBillingDueItem.create({ data: { organizationId, vendorId, documentId: vendorId + "-unpaid", periodKey: "invoice", dueDate: openDate, amountCents: 12345 } });
      const settlement = await tx.vendorBillingSettlement.create({ data: { organizationId, vendorId, kind: "PAYMENT", date: paidDate, amountCents: 100100, reference: vendorId, reason: "Synthetic settled invoice history", createdById: employee.id } });
      await tx.vendorBillingAllocation.createMany({ data: ids.map(documentId => ({
        organizationId, vendorId, documentId, settlementId: settlement.id, amountCents: 100, effectiveDate: paidDate
      })) });
    });
    const login = await page.request.post("/api/auth/login", { data: { email: manager, password: SHARED_DEVELOPMENT_PASSWORD } });
    expect(login.ok()).toBe(true);
    const response = await page.request.get(base);
    expect(response.ok()).toBe(true);
    const view = await response.json() as AccountingView;
    expect(view.vendorBalances?.complete).toBe(true);
    expect(view.vendorBalances?.open.filter(row => row.vendorId === vendorId)).toEqual([
      expect.objectContaining({ id: vendorId + "-unpaid", balanceCents: 12345, dueCents: 12345, direction: "PAYABLE" })
    ]);
  } finally {
    await db.$transaction([
      db.vendorBillingAllocation.deleteMany({ where: { organizationId, vendorId } }),
      db.vendorBillingSettlement.deleteMany({ where: { organizationId, vendorId } }),
      db.vendorBillingDueItem.deleteMany({ where: { organizationId, vendorId } }),
      db.vendorBillingDocument.deleteMany({ where: { organizationId, vendorId } }),
      db.vendor.deleteMany({ where: { organizationId, id: vendorId } })
    ]);
    await db.$disconnect();
  }
});

test("integration setup remembers a mapping and can pause or disconnect a sandbox feed", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_ACCOUNTING_PREVIEW !== "isolated", "Run only in the isolated accounting preview.");
  test.setTimeout(60_000);
  assertIsolatedAccountingPreview();
  const login = await page.request.post("/api/auth/login", { data: { email: manager, password: SHARED_DEVELOPMENT_PASSWORD } });
  expect(login.ok(), await login.text()).toBe(true);
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  await page.goto(consolePage);
  await openAccountingSection(page, "Import statements");
  const account = "Sandbox reconciliation " + randomUUID().slice(0, 8);
  await page.getByLabel("Account name", { exact: true }).fill(account);
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  const active = page.getByRole("combobox", { name: "Working account" });
  await expect(active.locator("option:checked")).toHaveText(account);
  const accountId = await active.inputValue();
  await page.getByRole("combobox", { name: "Test feed setting" }).selectOption("READY");
  await page.getByRole("button", { name: "Save setting", exact: true }).click();
  await expect(page.getByText("Test feed setting saved.", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "Evidence type" }).selectOption("TEST_FEED");
  await page.getByText("Column mapping and source account", { exact: true }).click();
  await page.getByLabel("Date column", { exact: true }).fill("Effective");
  await page.getByRole("button", { name: "Save mapping for next time" }).click();
  await expect(page.getByText("Import mapping saved for this account and source.", { exact: true })).toBeVisible();
  await page.reload();
  await active.selectOption(accountId);
  await openAccountingSection(page, "Import statements");
  await page.getByRole("combobox", { name: "Evidence type" }).selectOption("TEST_FEED");
  await page.getByText("Column mapping and source account", { exact: true }).click();
  await expect(page.getByLabel("Date column", { exact: true })).toHaveValue("Effective");
  await page.getByLabel("Import label").fill("Sandbox state changes");
  await page.getByLabel("Period start").fill("2026-11-01");
  await page.getByLabel("Period end").fill("2026-11-30");
  await page.getByLabel("CSV contents").fill("Effective,Description,Amount,Provider ID,Status,Replaces ID\n2026-11-05,Example,-10,P1,PENDING,\n2026-11-06,Example,-12,T1,POSTED,P1");
  await page.getByRole("button", { name: "Preview import", exact: true }).click();
  await page.getByRole("button", { name: "Import evidence", exact: true }).click();
  await expect(page.getByText("Import saved. The records are ready to review.", { exact: true })).toBeVisible();
  const read = async () => await (await page.request.get(base)).json() as AccountingView;
  const rows = (await read()).rows.filter(row => row.accountId === accountId);
  expect(rows.map(row => row.status)).toEqual(["REMOVED", "POSTED"]);
  await page.getByRole("combobox", { name: "Test feed setting" }).selectOption("DISCONNECTED");
  await page.getByRole("button", { name: "Save setting", exact: true }).click();
  await expect(page.getByText("Test feed setting saved.", { exact: true })).toBeVisible();
  await expect(page.getByText("A manager must set the test feed to Ready before importing sandbox events.", { exact: true })).toBeVisible();
  expect((await read()).rows.filter(row => row.accountId === accountId)).toEqual(rows);
  const institution = page.getByRole("combobox", { name: "Financial institution", exact: true });
  await institution.selectOption("WELLS_FARGO");
  await page.getByRole("button", { name: "Save institution", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Wells Fargo", exact: true })).toBeVisible();
  await expect(page.getByText("Live feed not connected", { exact: true })).toBeVisible();
  await institution.selectOption("CAPITAL_ONE");
  await page.getByRole("button", { name: "Save institution", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Capital One", exact: true })).toBeVisible();
  await page.reload();
  await expect(institution).toHaveValue("CAPITAL_ONE");
  await page.getByLabel("First row is a transaction, not column names").check();
  await page.getByText("Column mapping and source account", { exact: true }).click();
  await page.getByLabel("Date column", { exact: true }).fill("Column 1");
  await page.getByLabel("Description column", { exact: true }).fill("Column 5");
  await page.getByLabel("Signed amount column", { exact: true }).fill("Column 2");
  await page.getByLabel("Import label").fill("Statement with no column names");
  await page.getByLabel("Period start").fill("2026-10-01");
  await page.getByLabel("Period end").fill("2026-10-31");
  await page.getByLabel("Opening balance (USD)").fill("100");
  await page.getByLabel("Ending balance (USD)").fill("90");
  await page.getByLabel("CSV contents").fill("10/03/2026,-10,*,,First bank activity");
  await page.getByRole("button", { name: "Preview import", exact: true }).click();
  await expect(page.getByRole("region", { name: "Import preview", exact: true }).getByText("First bank activity")).toBeVisible();
  await page.getByRole("button", { name: "Import evidence", exact: true }).click();
  await expect.poll(async () => (await read()).rows.filter(row => row.accountId === accountId && row.kind === "BANK").length).toBe(1);
});
