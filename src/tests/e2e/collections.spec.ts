/**
 * Collections browser tests: every screen at desktop and phone width, accessibility (axe),
 * a real workflow (log contact, record promise, preview a dry-run text, save settings) and
 * the collector's restrictions.
 *
 * Needs a synthetic Collections fixture and a loopback server in PILOT/DRY_RUN.
 * See docs/COLLECTIONS_PARALLEL_TESTING.md.
 */
import { readFileSync } from "node:fs";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

test.skip(process.env.RUN_COLLECTIONS_BROWSER !== "1", "Requires the local Collections test database and fixture.");

if (process.env.RUN_COLLECTIONS_BROWSER === "1") {
  const url = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://invalid");
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.port === "3000" || url.port !== process.env.COLLECTIONS_TEST_PORT || url.username || url.password || url.pathname !== "/" || url.search || url.hash || process.env.PLAYWRIGHT_SKIP_WEB_SERVER !== "1") {
    throw new Error("Collections browser tests require an explicitly selected loopback fixture server on a non-default port.");
  }
}

type Fixture = { organizationId: string; adminToken: string; collectorToken: string; accountId: string };
const fixture = (): Fixture => JSON.parse(readFileSync(process.env.COLLECTIONS_BROWSER_FIXTURE_PATH ?? "tmp/collections/browser-fixture.json", "utf8"));

async function signedIn(context: BrowserContext, token: string, baseURL: string) {
  const origin = new URL(baseURL).origin;
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addCookies([{ name: "dispatch-board-session", value: token, url: baseURL }]);
  // The app-wide "Start The Day" reminder isn't part of Collections; keep it out of the way (as other browser tests do).
  await context.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: { error: "Operating rhythm outside this Collections test." } }));
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  return errors;
}

async function navigateReadOnly(page: Page, path: string) {
  // The local Next dev server may refresh the preceding route while a newly
  // requested route/API compiles. Retry only an aborted read-only navigation
  // once, then require the actual target response, URL, heading and checks.
  const navigate = () => page.goto(path, { waitUntil: "domcontentloaded" });
  return navigate().catch(error => {
    if (!(error instanceof Error) || !error.message.includes("net::ERR_ABORTED")) throw error;
    console.warn(`Retrying one aborted read-only navigation: ${path}`);
    return navigate();
  });
}

async function checkPage(page: Page, path: string, heading: string | RegExp, name: string) {
  const response = await navigateReadOnly(page, path);
  expect(response?.status(), `${path} should load`).toBeLessThan(400);
  await expect(page).toHaveURL(new URL(path, page.url()).href);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible({ timeout: 30_000 });
  const axe = await new AxeBuilder({ page }).include("[data-collections-page]").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(axe.violations.map(v => `${v.id}: ${v.nodes.slice(0, 3).map(n => `${n.target.join(" ")} (${n.any[0]?.message ?? ""})`).join(" | ")}`), `${path} accessibility`).toEqual([]);
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => {
      const root = document.querySelector("[data-collections-page]") as HTMLElement | null;
      return root ? root.scrollWidth - root.clientWidth : 0;
    });
    expect(overflow, `${path} should not scroll sideways at ${width}px`).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath(`${name}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1366, height: 900 });
}

test.describe("Collections screens", () => {
  test.describe.configure({ mode: "serial" });

  test("account workbench keeps grouped navigation, evidence and responsive controls", async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const f = fixture();
    const context = await browser.newContext({ serviceWorkers: "block" });
    await signedIn(context, f.adminToken, baseURL!);
    const page = await context.newPage();
    const errors = watchErrors(page);
    const path = `/collections/accounts/${f.accountId}`;
    await checkPage(page, path, /\w+/, "account-workbench");
    await expect(page.getByRole("heading", { name: "Account conditions" })).toBeVisible();
    await page.locator("summary").filter({hasText:"Recent payment evidence"}).click();
    await expect(page.getByRole("heading", { name: "Recent payment evidence" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Payment behavior" })).toBeVisible();
    await expect(page.getByRole("button", { name: "View performance" })).toBeVisible();
    const summary = page.getByRole("region", { name: "Account summary" });
    await expect(summary.getByText("Calculated past due", { exact: true })).toBeVisible();
    await expect(summary.getByText("AutoPay", { exact: true })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Customer and vehicle" }).getByRole("button", { name: "Manage contact" })).toBeVisible();
    const nav = page.getByRole("tablist", { name: "Account sections" });
    await expect(nav.getByRole("tab")).toHaveCount(7);
    await nav.getByRole("tab", { name: "Overview" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(nav.getByRole("tab", { name: "Collections", exact: true })).toBeFocused();
    await expect(page.getByRole("group", { name: "Collections views" }).getByRole("button", { name: "Contact", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("tab", { name: "Account activity", exact: true })).toHaveAttribute("aria-selected", "true");
    const activity = page.getByRole("region", { name: "Collections activity" });
    await expect(activity.getByRole("group", { name: "Activity filters" })).toBeVisible();
    const noteText = `Synthetic browser note ${Date.now()}`;
    await page.getByRole("group", { name: "Account actions" }).getByRole("button", { name: "Add note", exact: true }).click();
    await activity.getByLabel("Internal note").fill(noteText);
    await activity.getByRole("button", { name: "Save note" }).click();
    await expect(activity.getByText(noteText, { exact: true })).toBeVisible();
    await navigateReadOnly(page, `${path}?view=contact&sheet=activity`);
    // Wait for the persisted activity to load after hydration, not merely the server-rendered form.
    await expect(activity.getByText(noteText,{exact:true})).toBeVisible({timeout:30000});
    await activity.getByRole("button", { name: "Notes", exact: true }).click();
    await activity.getByLabel("Search activity comments").fill(noteText);
    await activity.getByRole("button", { name: "Search", exact: true }).click();
    await expect(activity.getByText(noteText, { exact: true })).toBeVisible();
    await page.getByRole("group", { name: "Account actions" }).getByRole("button", { name: "Fee / credit" }).click();
    await expect(page.getByRole("tab", { name: "Extensions / fees" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(/Post authorized entries in the financial system and record verification/)).toBeVisible();
    await expect(page.getByText(/parallel testing/i)).toHaveCount(0);
    await nav.getByRole("tab", { name: "Collections", exact: true }).click();
    await page.getByRole("group", { name: "Collections views" }).getByRole("button", { name: "Flags & details" }).click();
    await expect(page.getByRole("tab", { name: "Customer link" })).toBeVisible();
    await navigateReadOnly(page, `${path}?view=ledger&sheet=contract`);
    await expect(nav.getByRole("tab", { name: "Payments", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("group", { name: "Payments views" }).getByRole("button", { name: "Ledger", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.setViewportSize({ width: 1024, height: 900 });
    // A read-only tab change is safe to retry while the freshly loaded client hydrates.
    await expect(async () => {
      const overview = nav.getByRole("tab", { name: "Overview" });
      await overview.click();
      await expect(overview).toHaveAttribute("aria-selected", "true", { timeout: 1000 });
    }).toPass({ timeout: 30000 });
    expect(await page.locator("[data-collections-page]").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 390, height: 844 });
    const customerToggle = page.getByRole("button", { name: "Customer & vehicle details" });
    await expect(customerToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#account-customer-details")).toBeHidden();
    await customerToggle.click();
    await expect(page.locator("#account-customer-details")).toBeVisible();
    await customerToggle.click();
    await page.getByRole("group", { name: "Account actions" }).getByRole("button", { name: "Record payment" }).click();
    await expect(page.getByRole("tabpanel", { name: "Record payment" })).toBeFocused();
    expect(await page.locator("[data-collections-page]").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator("#account-customer-details")).toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  });

  test("every screen loads, is accessible, and fits a phone", async ({ browser, baseURL }) => {
    test.setTimeout(300_000);
    const f = fixture();
    const context = await browser.newContext({ serviceWorkers: "block" });
    await signedIn(context, f.adminToken, baseURL!);
    const page = await context.newPage();
    const errors = watchErrors(page);
    await checkPage(page, "/collections", "Collections Command Center", "home");
    await checkPage(page, "/collections/approvals", /decision|requests/i, "approvals");
    await checkPage(page, "/collections/queue", "Today's collections queue", "queue");
    await checkPage(page, "/collections/queue?tab=REPO", "Today's collections queue", "queue-repo");
    await checkPage(page, "/collections/queue?dateField=due&when=this_month", "Today's collections queue", "queue-due-this-month");
    await expect(page.getByText(/Payment due date: This month/)).toBeVisible();
    await page.getByRole("link", { name: "Never contacted" }).click();
    await expect(page.getByText(/Last contact: No date \(never\)/)).toBeVisible();
    await checkPage(page, "/collections/accounts", /Accounts/, "accounts");
    await checkPage(page, `/collections/accounts/${f.accountId}`, /SAMPLE|Sample|FAKE|\w+/, "account");
    for (const view of ["contact", "promises", "insurance", "recovery", "ledger", "details", "history", "documents"]) await checkPage(page, `/collections/accounts/${f.accountId}?view=${view}`, /\w+/, `account-${view}`);
    await checkPage(page, `/collections/accounts/${f.accountId}/document-library`, "Document Library", "account-library");
    await checkPage(page, "/collections/servicing", "Servicing workbench", "servicing");
    await checkPage(page, "/collections/documents", "Document management", "document-management");
    await checkPage(page, "/collections/inbox", "Inbox", "inbox");
    await checkPage(page, "/collections/import", /Import/, "import");
    await checkPage(page, "/collections/dashboard", "Collections dashboard", "dashboard");
    await checkPage(page, "/collections/settings", "Collections settings", "settings");
    await checkPage(page, "/collections/playbook", "Collections playbook", "playbook");
    await checkPage(page, "/collections/integrations", "Integrations", "integrations");
    await checkPage(page, "/collections/reconciliation?filter=ALL", "Reconciliation", "reconciliation");
    await checkPage(page, "/collections/forecast", "Payment schedule outlook", "forecast");
    await checkPage(page, "/collections/settlement", "Settlement & deposits", "settlement");
    expect(errors).toEqual([]);
    await context.close();
  });

  test("an admin works an account: contact, promise, dry-run text, settings", async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const f = fixture();
    const context = await browser.newContext({ serviceWorkers: "block" });
    await signedIn(context, f.adminToken, baseURL!);
    const page = await context.newPage();
    const errors = watchErrors(page);
    page.setDefaultTimeout(20_000);

    await page.goto(`/collections/accounts/${f.accountId}`);
    await expect(page.getByLabel("Do this next")).toBeVisible();
    const actions = page.getByRole("group", { name: "Account actions" });
    await actions.getByRole("button", { name: "Add promise", exact: true }).click();
    const promise = page.locator("#promise");
    await expect(page.getByRole("tab", { name: /Add promise/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: "Record payment" })).toBeHidden();
    await promise.getByLabel("Amount ($)").first().fill("125");
    await actions.getByRole("button", { name: "Record payment", exact: true }).click();
    await expect(page.getByRole("tabpanel", { name: "Record payment" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save promise" })).toBeHidden();
    await page.getByRole("tab", { name: /Payment plans/ }).click();
    await expect(page.getByRole("button", { name: "Save plan" })).toBeVisible();
    await actions.getByRole("button", { name: "Add promise", exact: true }).click();
    await expect(promise.getByLabel("Amount ($)").first()).toHaveValue("125");
    await promise.getByLabel("Promised date").fill(new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10));
    await promise.getByRole("button", { name: "Save promise" }).click();
    await expect(promise.getByRole("status")).toBeVisible();
    await expect(promise.getByText("$125.00").first()).toBeVisible();

    await page.getByRole("tablist", { name: "Account sections" }).getByRole("tab", { name: "Collections", exact: true }).click();
    await page.getByRole("tab", { name: "Log contact", exact: true }).click();
    const log = page.locator("#log");
    await expect(log).toBeVisible();
    await log.getByLabel("How").selectOption("EMAIL_OUT");
    await expect(log.getByLabel("Email used")).toBeVisible();
    await expect(log.getByLabel("Phone number used")).toHaveCount(0);
    await log.getByLabel("Email used").selectOption("__other__");
    await expect(log.getByLabel("Actual contact detail used")).toBeVisible();
    await log.getByLabel("How").selectOption("TEXT_OUT");
    await expect(log.getByLabel("Phone number used")).toBeVisible();
    await expect(log.getByLabel("Actual contact detail used")).toHaveCount(0);
    await page.getByRole("tab", { name: "Send message" }).click();
    await expect(log).toBeHidden();
    const message = page.locator("#message");
    await message.getByLabel("Template").selectOption("PAST_DUE_DAY1");
    await message.getByRole("button", { name: "Preview" }).click();
    await expect(message.getByText(/Reply STOP to opt out/).first()).toBeVisible();

    await page.goto("/collections/settings");
    await page.getByLabel("Zelle recipient").fill("payments@example.test");
    await page.getByLabel("What changed and why (saved in the history)").fill("Browser test");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("status")).toContainText(/saved|Nothing changed/);

    await navigateReadOnly(page, "/collections/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: "Collections dashboard" })).toBeVisible();
    const csv = await page.request.get("/api/collections/dashboard?format=csv&table=buckets", { maxRedirects: 0 });
    expect(csv.status()).toBe(200);
    expect(await csv.text()).toContain("Bucket,Accounts");
    expect(errors).toEqual([]);
    await context.close();
  });

  test("a collector can work accounts but not change settings or approve", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const f = fixture();
    const context = await browser.newContext({ serviceWorkers: "block" });
    await signedIn(context, f.collectorToken, baseURL!);
    const page = await context.newPage();
    await page.goto("/collections/queue");
    await expect(page.getByRole("heading", { level: 1, name: "Today's collections queue" })).toBeVisible({ timeout: 30_000 });
    expect((await page.request.get("/api/collections/settings", { maxRedirects: 0 })).status()).toBe(403);
    const menu = page.getByRole("navigation", { name: "Collections" });
    await expect(menu.getByRole("link", { name: "Queue" })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Settings" })).toHaveCount(0);
    await expect(menu.getByRole("link", { name: "Import" })).toHaveCount(0);
    // The page answers with the app's "not found" screen (streamed, so the status can still be 200).
    await page.goto("/collections/settings");
    await expect(page.getByRole("heading", { name: "Collections settings" })).toHaveCount(0);
    await expect(page.getByLabel("Dealership details")).toHaveCount(0);
    await expect(page.getByText(/not found|isn't available|no longer available|could not be found/i).first()).toBeVisible({ timeout: 30_000 });
    await page.goto(`/collections/accounts/${f.accountId}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark verified" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await context.close();
  });

  test("signed-out visitors and unsigned webhooks get nothing", async ({ request }) => {
    expect((await request.get("/api/collections/queue", { maxRedirects: 0 })).status()).toBeGreaterThanOrEqual(401);
    const hook = await request.post("/api/collections/sms/inbound", { maxRedirects: 0, headers: { "content-type": "application/x-www-form-urlencoded" }, data: "From=%2B16125550123&Body=STOP" });
    // The live callback route is intentionally hidden until tenant-bound routing is approved.
    expect(hook.status()).toBe(404);
  });
});

// Payment operations is intentionally verified against the same isolated fixture only.
test("payment register, activation and receipt-close navigation", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    await signedIn(context, fixture().adminToken, baseURL!);
    const page = await context.newPage();
    const errors = watchErrors(page);
    await checkPage(page, "/collections/payments", "Payments", "payment-register");
    await expect(page.getByRole("heading", { name: "Payment register" })).toBeVisible();
    await page.getByRole("combobox", { name: "Status" }).selectOption("PENDING");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/status=PENDING/);
    await checkPage(page, "/collections/activation", "Account servicing activation", "servicing-activation");
    await expect(page.getByRole("button", { name: "Apply filters" })).toBeVisible();
    await checkPage(page, "/collections/daily-close?view=receipts", "Daily close", "receipt-close");
    await expect(page.getByRole("heading", { name: "Receipt reconciliation" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save receipt reconciliation" })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

test("cashier issues a receipt and manager reconciles actual funds before account activation", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const f = fixture();
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    await signedIn(context, f.adminToken, baseURL!);
    const page = await context.newPage();
    const errors = watchErrors(page);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const closePath = "/collections/daily-close?date=" + today + "&view=receipts";
    await navigateReadOnly(page, closePath);
    await expect(page.getByText("$0.00 received (0)", { exact: true })).toBeVisible({ timeout: 30_000 });
    await navigateReadOnly(page, "/collections/accounts/" + f.accountId + "?view=promises&sheet=payment");
    const payment = page.getByRole("tabpanel", { name: "Record payment" });
    await expect(payment).toBeVisible({ timeout: 30_000 });
    await payment.getByLabel("Amount ($)", { exact: true }).fill("37.50");
    await payment.getByLabel("Payment method").selectOption("CASH");
    await payment.getByLabel("Paid on").fill(today);
    await payment.getByLabel(/Funds received/).check();
    await payment.getByRole("button", { name: "Record received payment" }).click();
    const acknowledgement = payment.getByRole("status").filter({ hasText: "Payment received." });
    await expect(acknowledgement).toBeVisible();
    const href = await acknowledgement.getByRole("link", { name: "Print receipt" }).getAttribute("href");
    expect(href).toContain("payment-acknowledgment?reportedPaymentId=");
    const pdf = await page.request.get(href!);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
    await navigateReadOnly(page, "/collections/payments?from=" + today + "&to=" + today);
    const row = page.getByRole("row").filter({ hasText: "$37.50" });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Received");
    await expect(row).toContainText("Awaiting application");
    await expect(row.getByRole("link", { name: "Receipt", exact: true })).toHaveAttribute("href", href!);
    await navigateReadOnly(page, closePath);
    await expect(page.getByText("$37.50 received (1)", { exact: true })).toBeVisible();
    const submitReview = async (amount: string, acknowledge: boolean) => {
      await page.getByLabel("Cash observed funds").fill(amount);
      await page.getByLabel("Independent evidence reference").fill("Synthetic cashier drawer count");
      await page.getByLabel("Exception and follow-up (if needed)").fill("Synthetic pending activation follow-up");
      await page.getByLabel(/I checked blank methods/).check();
      await page.getByLabel(/I checked independent receipt evidence/).check();
      await page.getByLabel(/Carry forward pending applications/).setChecked(acknowledge);
      await page.getByRole("button", { name: "Save receipt reconciliation" }).click();
    };
    await submitReview("36.50", true);
    await expect(page.getByText("Open · differences", { exact: true })).toBeVisible();
    await page.reload();
    await submitReview("37.50", false);
    await expect(page.getByText("Open · pending acknowledgment", { exact: true })).toBeVisible();
    await page.reload();
    await submitReview("37.50", true);
    await expect(page.getByText("Reconciled", { exact: true })).toBeVisible();
    await expect(page.getByText("$37.50 received (1)", { exact: true })).toBeVisible();
    await expect(page.locator("span").filter({ hasText: /^Pending application: \$37\.50 \(1\)$/ })).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});
