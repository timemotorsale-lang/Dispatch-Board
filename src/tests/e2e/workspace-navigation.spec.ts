import { expect, test } from "@playwright/test";

test.skip(process.env.PLAYWRIGHT_CAMERA_PREVIEW !== "isolated" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.PLAYWRIGHT_BASE_URL ?? ""),
  "Requires the isolated staff workspace preview.");

const ready = expect.configure({ timeout: 30_000 });

test("desktop sidebar preference carries from Dispatch to Repair and CRM; mobile navigation overlays the form", async ({ page }) => {
  test.setTimeout(210_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);

  await page.goto("/board");
  const workspace = page.locator(".app-workspace");
  const collapse = page.getByRole("button", { name: "Collapse navigation", exact: true });
  const expand = page.getByRole("button", { name: "Expand navigation", exact: true });
  await ready(collapse).toBeVisible();
  const originalWidth = (await workspace.boundingBox())!.width;
  // The navigation is server-rendered before its toggle has hydrated.
  await expect(async () => {
    if (await collapse.isVisible()) { await collapse.focus(); await page.keyboard.press("Enter"); }
    await expect(expand).toBeFocused({ timeout: 500 });
  }).toPass({ timeout: 15000 });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  expect((await workspace.boundingBox())!.width).toBeGreaterThan(originalWidth + 100);

  const dispatchLinks = page.getByRole("navigation", { name: "Dispatch Board navigation" });
  const daily = dispatchLinks.getByRole("link", { name: "Daily Priorities", exact: true });
  await daily.hover();
  await expect(page.getByRole("tooltip", { name: "Daily Priorities" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip", { name: "Daily Priorities" })).toBeHidden();
  await daily.focus();
  await expect(page.getByRole("tooltip", { name: "Daily Priorities" })).toBeVisible();
  await daily.press("Enter");
  await expect(page).toHaveURL(/\/board\/repair-priorities/);

  await page.goto("/vehicles/repair-orders?intakeSource=WALK_IN");
  await ready(expand).toBeVisible();
  const collapsedWidth = (await workspace.boundingBox())!.width;
  const search = page.getByPlaceholder(/Search name, phone, email, VIN/);
  await ready(search).toBeVisible();
  await search.fill("Synthetic intake search");
  await expand.click();
  await ready(collapse).toHaveAttribute("aria-expanded", "true");
  expect((await workspace.boundingBox())!.width).toBeLessThan(collapsedWidth - 40);
  await expect(search).toHaveValue("Synthetic intake search");
  await ready(page.locator("footer.sic-footer")).toBeVisible();
  await collapse.click();
  await page.reload();
  await ready(expand).toBeVisible();
  const repairRail = page.locator(".app-frame > .app-sidebar");
  expect((await repairRail.boundingBox())!.width).toBeLessThanOrEqual(60);
  await expect(page.locator("footer.sic-footer")).toHaveCSS("left", "60px");

  await page.goto("/crm-next/customers");
  const crmSidebar = page.getByRole("complementary", { name: "Customer Console navigation" });
  await ready(crmSidebar.getByRole("button", { name: "Expand navigation", exact: true })).toBeVisible();
  const needsAttention = crmSidebar.getByRole("link", { name: "Needs Attention", exact: true });
  await needsAttention.hover();
  await expect(page.getByRole("tooltip", { name: "Needs Attention" })).toBeVisible();
  await expect(crmSidebar.getByRole("link", { name: "Add Customer", exact: true })).toBeVisible();
  await needsAttention.click();
  await expect(page).toHaveURL(/\/crm-next\/needs-attention/);

  await page.goto("/sales");
  const salesSidebar = page.getByRole("complementary", { name: "Sales Workspace sidebar" });
  await ready(salesSidebar.getByRole("button", { name: "Expand navigation", exact: true })).toBeVisible();
  const workQueue = salesSidebar.getByRole("button", { name: "Revenue Work Queue", exact: true });
  await workQueue.hover();
  await expect(page.getByRole("tooltip", { name: "Revenue Work Queue" })).toBeVisible();
  await workQueue.click();
  await expect(workQueue).toHaveAttribute("aria-pressed", "true");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/vehicles/repair-orders?intakeSource=WALK_IN");
  const mobileMenu = page.getByRole("button", { name: "Open navigation", exact: true });
  await ready(mobileMenu).toHaveAttribute("aria-expanded", "false");
  const drawer = page.locator(".app-frame > .app-sidebar");
  await expect(drawer).toBeHidden();
  const mobileWidth = (await workspace.boundingBox())!.width;
  await mobileMenu.click();
  const close = drawer.getByRole("button", { name: "Close navigation", exact: true });
  await ready(close).toBeFocused();
  await expect(workspace).toHaveAttribute("inert", "");
  expect((await workspace.boundingBox())!.width).toBe(mobileWidth);
  await page.keyboard.press("Escape");
  await ready(mobileMenu).toBeFocused();
  await expect(drawer).toBeHidden();
  await ready(search).toBeVisible();

  await page.goto("/capture");
  await expect(page.locator(".app-frame > .app-sidebar")).toHaveCount(0);
  await ready(mobileMenu).toBeVisible();
  await mobileMenu.click();
  const focusedDrawer = page.getByRole("dialog", { name: "Workspace navigation" });
  await ready(focusedDrawer.getByRole("button", { name: "Close navigation" })).toBeFocused();
  await page.keyboard.press("Escape");
  await ready(mobileMenu).toBeFocused();
});

test("the full-screen Appointment Board uses a navigation drawer without resetting the schedule", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.context().route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);
  await page.goto("/board");
  await ready(page.getByRole("button", { name: "Collapse navigation", exact: true })).toBeVisible();
  const collapse = page.getByRole("button", { name: "Collapse navigation", exact: true });
  await expect(async () => {
    if (await collapse.isVisible()) await collapse.click();
    await expect(page.getByRole("button", { name: "Expand navigation", exact: true })).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 15000 });

  await page.goto("/appointments?view=board&localDate=2026-11-26");
  const board = page.locator(".appointment-schedule-board");
  const menu = board.getByRole("button", { name: "Open navigation", exact: true });
  const drawer = page.getByRole("dialog", { name: "Workspace navigation" });
  await ready(menu).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".app-frame > .app-sidebar")).toHaveCount(0);
  await board.getByRole("button", { name: "Next appointment date", exact: true }).click();
  const date = board.getByRole("button", { name: /Current date is/ });
  await expect(date).not.toHaveAccessibleName(/2026-11-26/);
  const chosenDate = await date.getAttribute("aria-label");
  const view = board.getByLabel("Schedule view");
  await view.selectOption("week");
  await board.getByText("Filters", { exact: true }).click();
  const category = board.getByLabel("Filter appointment category");
  const nonDefaultCategory = await category.locator("option").nth(1).getAttribute("value");
  await category.selectOption(nonDefaultCategory!);
  const boardWidth = (await board.boundingBox())!.width;
  const currentUrl = page.url();
  await menu.click();
  await ready(drawer.getByRole("button", { name: "Close navigation", exact: true })).toBeFocused();
  await expect(drawer.getByRole("link", { name: "Today Flow", exact: true })).toBeVisible();
  await expect(page.locator(".app-workspace")).toHaveAttribute("inert", "");
  expect((await board.boundingBox())!.width).toBe(boardWidth);
  await page.keyboard.press("Escape");
  await ready(menu).toBeFocused();
  await expect(drawer).toBeHidden();
  await expect(page).toHaveURL(currentUrl);
  await expect(date).toHaveAttribute("aria-label", chosenDate!);
  await expect(view).toHaveValue("week");
  await expect(category).toHaveValue(nonDefaultCategory!);

  await page.setViewportSize({ width: 390, height: 844 });
  await menu.click();
  await ready(drawer.getByRole("button", { name: "Close navigation", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Dismiss navigation", exact: true }).click({ position: { x: 380, y: 80 } });
  await ready(menu).toBeFocused();
  await expect(drawer).toBeHidden();
  await expect(date).toHaveAttribute("aria-label", chosenDate!);
  await board.getByRole("link", { name: "Exit schedule", exact: true }).click();
  await expect(page).toHaveURL(/section=today/);
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page.getByRole("button", { name: "Expand navigation", exact: true })).toBeVisible();
});

test("CCC Home, Manager Workspace, and Tasks keep their sidebar links when collapsed", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await page.addInitScript(() => localStorage.setItem("dispatch-board.sidebar", "collapsed"));
  await page.context().route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);
  for (const [path, sidebar, label] of [
    ["/command-center", "Command Center sidebar", "Reports"],
    ["/manager-workspace?mode=coo", "Manager Workspace sidebar", "Team & Workflow Routes"],
    ["/tasks", "Tasks Workspace sidebar", "Completed"],
  ]) {
    await page.goto(path);
    const rail = page.getByRole("complementary", { name: sidebar, exact: true });
    await ready(rail.getByRole("button", { name: "Expand navigation" })).toBeVisible();
    const icon = rail.getByRole("link").filter({ has: page.getByText(label, { exact: true }) });
    await expect(icon.locator("svg")).toBeVisible();
    await icon.scrollIntoViewIfNeeded();
    await expect(icon).toBeInViewport({ ratio: 1 });
    await icon.hover();
    await expect(page.getByRole("tooltip", { name: label })).toBeVisible();
  }
});

test.describe("touch on a wide screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1440, height: 900 } });

  test("press and hold reads an icon without navigating; tap still opens it", async ({ page }) => {
    expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);
    await page.goto("/board");
    const collapse = page.getByRole("button", { name: "Collapse navigation", exact: true });
    await expect(async () => {
      if (await collapse.isVisible()) await collapse.tap();
      await expect(page.getByRole("button", { name: "Expand navigation", exact: true })).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 15000 });
    const icon = page.getByRole("navigation", { name: "Dispatch Board navigation" }).getByRole("link", { name: "Daily Priorities", exact: true });
    await expect(icon).toBeVisible();
    const before = page.url();
    const box = (await icon.boundingBox())!;
    const client = await page.context().newCDPSession(page);
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await expect(page.getByRole("tooltip", { name: "Daily Priorities" })).toBeVisible();
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page).toHaveURL(before);
    await icon.tap();
    await expect(page).toHaveURL(/\/board\/repair-priorities/);
  });
});
