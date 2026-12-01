import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db/client";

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
    await expect(home).toHaveAttribute("href", "/operations-coordinator");
    await priorities.click();
    await expect(page).toHaveURL(/\/board\/repair-priorities\?returnTo=%2Foperations-coordinator/);
    await home.click();
    await expect(page).toHaveURL(/\/operations-coordinator$/);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/board");
    await expect(home).toBeVisible();
    await topbar.getByRole("button", { name: "Open navigation", exact: true }).click();
    await expect(navigation.getByRole("link", { name: "Daily Priorities", exact: true })).toBeVisible();
    await page.getByRole("complementary", { name: "Dispatch Board sidebar" })
      .getByRole("button", { name: "Close navigation", exact: true }).click();
    await home.click();
    await expect(page).toHaveURL(/\/operations-coordinator$/);
  } finally {
    await prisma.user.delete({ where: { id: staff.id } });
  }
});
