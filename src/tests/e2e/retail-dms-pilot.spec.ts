import { expect, test, type Page } from "@playwright/test";

const mode = process.env.RETAIL_DMS_E2E_MODE;
const manager = "morgan.manager@local.test";
const coordinator = "avery.ops@local.test";

async function signIn(page: Page, email: string) {
  const response = await page.request.post("/api/auth/login", { data: { email, password: "dispatch123!" } });
  expect(response.ok()).toBeTruthy();
}

test.describe("Retail DMS on an isolated, seeded preview", () => {
  test.skip(mode !== "on" && mode !== "off", "Set RETAIL_DMS_E2E_MODE for an explicitly configured isolated preview.");

  test("manager sees both launchers only when the pilot is enabled", async ({ page }) => {
    await signIn(page, manager);
    await page.goto("/command-center");
    await expect(page.getByRole("heading", { name: "Command Control Center", exact: true })).toBeVisible();
    const header = page.locator(".ccc-topbar").getByRole("link", { name: "Retail DMS", exact: true });
    const tile = page.locator(".ccc-home-console-grid").getByRole("link", { name: /Retail DMS/ });
    if (mode === "off") {
      await expect(header).toHaveCount(0);
      await expect(tile).toHaveCount(0);
      await page.goto("/retail");
      await expect(page.getByRole("heading", { name: "This shortcut is no longer available." })).toBeVisible();
      return;
    }
    await expect(header).toBeVisible();
    await expect(tile).toBeVisible();
    await tile.click();
    await expect(page.getByRole("heading", { name: "Retail DMS", exact: true })).toBeVisible();
    const tools = page.getByRole("navigation", { name: "Retail DMS tools" });
    await expect(tools.getByRole("link", { name: /^Inventory/ })).toHaveAttribute("href", /^\/vehicles\/inventory\/units\?locationId=/);
    await expect(tools.getByRole("link", { name: /^Customers/ })).toHaveAttribute("href", "/crm-next/customers");
    await expect(tools.getByRole("link", { name: /^Deals/ })).toHaveAttribute("href", "/crm-next/deals");
    await expect(tools.getByRole("link", { name: /^Paperwork/ })).toHaveAttribute("href", "/sales-documents");
    await expect(page.getByRole("link", { name: "Leads" })).toHaveAttribute("href", "/crm-next/pipeline");
    await page.goBack();
    await expect(tile).toBeVisible();
    await page.goto("/board");
    const shortcuts = page.getByRole("navigation", { name: "Dispatch shortcuts" });
    await expect(shortcuts.getByRole("link", { name: "CCC Home" })).toBeVisible();
    await expect(shortcuts.getByRole("link", { name: "Retail DMS" })).toBeVisible();
  });

  test("coordinator enters without CCC, with mobile and keyboard access", async ({ page }) => {
    test.skip(mode !== "on", "Requires enabled pilot.");
    await signIn(page, coordinator);
    await page.goto("/command-center");
    await expect(page).not.toHaveURL(/\/command-center$/);
    await expect(page.locator(".ccc-topbar").getByRole("link", { name: "Retail DMS", exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const mobile = page.getByRole("navigation", { name: "Mobile home and capture tools" }).getByRole("link", { name: "Retail DMS", exact: true });
    await expect(mobile).toBeVisible();
    await mobile.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Retail DMS", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });

  test("retail home resolves the existing vehicle, deal, and delivery appointment", async ({ page }) => {
    test.skip(mode !== "on", "Requires enabled pilot.");
    await signIn(page, manager);
    await page.goto("/retail");
    await expect(page.getByRole("heading", { name: "My work", exact: true })).toBeVisible();
    const delivery = page.getByRole("link", { name: /^Open delivery appointment/ });
    await expect(delivery).toHaveAttribute("href", /appointment=APT-RETAIL-PREVIEW-01/);
    await expect(page.getByRole("link", { name: /^Resume deal/ })).toHaveAttribute("href", "/retail/deals/retail-dms-preview-cash");
    const search = page.getByRole("searchbox", { name: /Search customer/ });
    await search.fill("RETAIL-SYN-01");
    await search.press("Enter");
    await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /2003 Honda Accord/ })).toHaveAttribute("href", /inventoryUnitId=retail-dms-preview-unit/);
    await expect(page.getByRole("link", { name: /Deal #/ })).toHaveAttribute("href", "/retail/deals/retail-dms-preview-cash");
  });

  test("manager can find the existing claims workflow from Retail DMS and return", async ({ page }) => {
    test.skip(mode !== "on", "Requires enabled pilot.");
    await signIn(page, manager);
    await page.goto("/retail");
    const tools = page.getByRole("navigation", { name: "Retail DMS tools" });
    await tools.getByText("All tools", { exact: true }).click();
    const findTool = tools.getByRole("searchbox", { name: "Find a tool" });
    await findTool.fill("adjuster");
    const claims = tools.getByRole("link", { name: "Insurance claims", exact: true });
    await expect(claims).toBeVisible();
    await expect(claims).toHaveAttribute("href", "/vehicles/claims-desk");
    await claims.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/vehicles\/claims-desk$/);
    await expect(page.getByRole("heading", { name: "Claim Desk", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Find claims", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start claim", exact: true })).toBeVisible();
    await page.locator(".ccc-topbar").getByRole("link", { name: "Retail DMS", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Retail DMS", exact: true })).toBeVisible();
  });

  test("sales non-pilot and mechanic cannot enter directly", async ({ browser }) => {
    test.skip(mode !== "on", "Requires enabled pilot.");
    for (const email of ["jordan.sales@local.test", "casey.mechanic@local.test"]) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await signIn(page, email);
        await page.goto("/retail");
        await expect(page.getByRole("heading", { name: "This shortcut is no longer available." })).toBeVisible();
        await expect(page.getByRole("link", { name: "Retail DMS", exact: true })).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
  });
});
