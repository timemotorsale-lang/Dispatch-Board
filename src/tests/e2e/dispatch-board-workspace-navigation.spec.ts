import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db/client";

test("managers can open CCC Home and My Workspace from a tidy Dispatch header", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", {
    data: { email: "morgan.manager@local.test", password: "dispatch123!" }
  });
  expect(login.ok()).toBe(true);
  const topbar = page.locator(".app-topbar");
  const shortcuts = topbar.getByRole("navigation", { name: "Dispatch shortcuts" });
  const ccc = shortcuts.getByRole("link", { name: "CCC Home", exact: true });
  const workspace = shortcuts.getByRole("link", { name: "Back to My Workspace" });
  for (const width of [1480, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    await page.goto("/board");
    await expect(ccc).toBeInViewport({ ratio: 1 });
    await expect(workspace).toHaveAttribute("href", "/manager-workspace");
    await expect(workspace).toBeInViewport({ ratio: 1 });
    await expect(topbar.getByRole("button", { name: "Notifications", exact: true })).toBeInViewport({ ratio: 1 });
    await topbar.getByRole("button", { name: "Quick search", exact: true }).click();
    await expect(topbar.getByRole("searchbox", { name: "Search navigation" })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await ccc.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/command-center$/);
    await expect(page.getByRole("heading", { name: "Command Control Center", exact: true })).toBeVisible();
  }
  await page.goto("/board");
  await workspace.click();
  await expect(page).toHaveURL(/\/manager-workspace$/);
});

test("operations staff can open full Dispatch navigation and return to their workstation", async ({ page }) => {
  test.setTimeout(120_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("Dispatch navigation checks need an isolated preview database.");

  const seededStaff = await prisma.user.findUniqueOrThrow({
    where: { email: "pat.parts@local.test" },
    select: { passwordHash: true }
  });
  const staff = await prisma.user.create({
    data: {
      email: `dispatch-navigation-${randomUUID()}@local.test`,
      name: "Test Operations Staff",
      passwordHash: seededStaff.passwordHash,
      userRoles: { create: ["Office Manager", "Marketing/Advertisement Manager"].map((name) => ({
        role: { connectOrCreate: { where: { name }, create: { name } } }
      })) }
    }
  });
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    const login = await page.request.post("/api/auth/login", {
      data: { email: staff.email, password: "dispatch123!" }
    });
    expect(login.ok()).toBe(true);
    await page.goto("/operations-coordinator");
    const coordinator = page.getByRole("complementary", { name: "Operations Coordinator sidebar" });
    await coordinator.getByRole("link", { name: "Dispatch Board", exact: true }).click();
    await expect(page).toHaveURL(/\/board\?returnTo=%2Foperations-coordinator/);

    const navigation = page.getByRole("navigation", { name: "Dispatch Board navigation" });
    const topbar = page.locator(".app-topbar");
    const home = topbar.getByRole("link", { name: "Back to My Workspace" });
    const priorities = navigation.getByRole("link", { name: "Daily Priorities", exact: true });
    await expect(navigation.getByRole("link", { name: "Projects", exact: true })).toBeVisible();
    await expect(navigation.getByRole("link", { name: "Manager Review", exact: true })).toHaveCount(0);
    await expect(home).toHaveCount(1);
    await expect(topbar.getByRole("link", { name: "CCC Home", exact: true })).toHaveCount(0);
    const switcher = topbar.getByRole("button", { name: /Switch workspace/ });
    await switcher.click();
    await expect(topbar.getByRole("menu", { name: "Choose active workspace" })).toBeVisible();
    await switcher.click();
    await expect(home).toHaveAttribute("href", "/operations-coordinator");
    await priorities.click();
    await expect(page).toHaveURL(/\/board\/repair-priorities\?returnTo=%2Foperations-coordinator/);
    await home.click();
    await expect(page).toHaveURL(/\/operations-coordinator$/);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/board");
    await expect(home).toBeInViewport({ ratio: 1 });
    await switcher.click();
    await expect(topbar.getByRole("menu", { name: "Choose active workspace" })).toBeInViewport({ ratio: 1 });
    await switcher.click();
    await topbar.getByRole("button", { name: "Open navigation", exact: true }).click();
    await expect(navigation.getByRole("link", { name: "Daily Priorities", exact: true })).toBeVisible();
    await page.getByRole("complementary", { name: "Dispatch Board sidebar" })
      .getByRole("button", { name: "Close navigation", exact: true }).click();
    await home.click();
    await expect(page).toHaveURL(/\/operations-coordinator$/);
    await page.goto("/command-center");
    await expect(page).toHaveURL(/\/operations-coordinator$/);
  } finally {
    await prisma.user.delete({ where: { id: staff.id } });
  }
});
