import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

const base = process.env.PLAYWRIGHT_BASE_URL ?? "";
const database = new URL(process.env.DATABASE_URL ?? "postgresql://unused@localhost/unused");
test.skip(process.env.PLAYWRIGHT_CAMERA_PREVIEW !== "isolated" ||
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || database.hostname !== "127.0.0.1" ||
  !database.searchParams.get("schema")?.startsWith("dispatch_board_e2e_"),
  "Requires the isolated local test database and preview.");

test("non-Collections staff can open the permanent queue but see only their assigned work", async ({ page }) => {
  test.setTimeout(120_000);
  const db = new PrismaClient();
  const staffId = randomUUID();
  const marker = staffId.slice(0, 8);
  const email = `queue-${marker}@local.test`;
  const assigned = `Synthetic assigned collection ${marker}`;
  const unassigned = `Synthetic unassigned collection ${marker}`;
  const orgId = "org-time-motor-sales";
  try {
    const seed = await db.user.findUniqueOrThrow({ where: { email: "pat.parts@local.test" }, select: { passwordHash: true } });
    const location = await db.location.findFirstOrThrow({ where: { organizationId: orgId } });
    await db.user.create({ data: { id: staffId, name: "Synthetic queue staff", email, passwordHash: seed.passwordHash } });
    await db.userLocationAccess.create({ data: { userId: staffId, locationId: location.id, validFrom: new Date("2025-01-01") } });
    await db.collectionAccount.createMany({ data: [
      { organizationId: orgId, externalAccountId: `test-${marker}-assigned`, buyerNameRaw: assigned, assignedCollectorUserId: staffId, daysPastDue: 8, primaryPhone: "+16125550183", amountDueCents: 617839, vehicleDescriptionRaw: "Synthetic sedan" },
      { organizationId: orgId, externalAccountId: `test-${marker}-unassigned`, buyerNameRaw: unassigned, daysPastDue: 30 },
    ] });

    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    const login = await page.request.post("/api/auth/login", { data: { email, password: "dispatch123!" } });
    expect(login.ok()).toBe(true);
    await page.goto("/my-tasks");
    const sidebar = page.getByRole("complementary", { name: "Tasks Workspace sidebar" });
    await sidebar.getByRole("link", { name: "Collections Queue", exact: true }).click();
    await expect(page).toHaveURL(/\/collections\/queue$/, { timeout: 25000 });
    await expect(page.getByRole("heading", { name: "Today's collections queue" })).toBeVisible({ timeout: 25000 });
    const rows = page.getByRole("list", { name: "Your assigned collections accounts" });
    await expect(rows).toContainText(assigned);
    await expect(rows).toContainText("8 days past due");
    await expect(rows).not.toContainText(unassigned);
    await expect(rows).not.toContainText("6125550183");
    await expect(rows).not.toContainText("6,178.39");
    await expect(rows.getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Collections", exact: true }).getByRole("link")).toHaveCount(1);
    expect([403, 404]).toContain((await page.request.get("/api/collections/queue")).status());
    expect([403, 404]).toContain((await page.request.get("/api/collections/settings")).status());

    await page.goto("/collections/go?to=queue");
    await expect(page).toHaveURL(/\/collections\/queue$/, { timeout: 25000 });
    await expect(rows).toContainText(assigned);
  } finally {
    await db.collectionAccount.deleteMany({ where: { organizationId: orgId, externalAccountId: { startsWith: `test-${marker}-` } } });
    await db.user.deleteMany({ where: { id: staffId } });
    await db.$disconnect();
  }
});
