import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test } from "@playwright/test";

const preview = process.env.PLAYWRIGHT_BASE_URL ?? "";
const database = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;
const isolatedDatabase = database?.hostname === "127.0.0.1" &&
  (database.searchParams.get("schema")?.startsWith("dispatch_board_e2e_") ||
   (database.port === "55435" && database.pathname === "/camera_preview"));
test.skip(process.env.PLAYWRIGHT_CAMERA_PREVIEW !== "isolated" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(preview) || !isolatedDatabase,
  "Requires the isolated CRM preview and test database.");
test.use({ timezoneId: "UTC" });

test("Customer 360 shows the saved Central time of old and new notes after reopening", async ({ page }) => {
  test.setTimeout(90_000);
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  const db = new PrismaClient();
  const customerId = randomUUID();
  const legacyTime = new Date("2025-07-21T00:15:00.000Z");
  const oldBody = "Synthetic older handoff note";
  const newBody = "Synthetic newly saved handoff note";
  try {
    const owner = await db.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" }, select: { id: true } });
    await db.customer.create({ data: {
      id: customerId, organizationId: "org-time-motor-sales", ownerUserId: owner.id,
      customerNumber: `ACT-${customerId.slice(0, 8)}`, displayName: "Synthetic activity review"
    } });
    await db.customerNote.create({ data: { customerId, authorUserId: owner.id, body: oldBody, createdAt: legacyTime } });
    expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);

    const customerUrl = `/crm-next/customers/${customerId}`;
    await page.goto(customerUrl);
    await page.getByRole("link", { name: "Activity", exact: true }).click();
    const activity = page.getByRole("region", { name: "Customer activity", exact: true });
    const oldTime = activity.getByRole("listitem").filter({ hasText: oldBody }).locator("time");
    await expect(oldTime).toHaveAttribute("datetime", legacyTime.toISOString());
    await expect(oldTime).toHaveText("Jul 20, 2025, 7:15 PM Central");

    const saved = await page.request.post(`/api/crm-next/customers/${customerId}/actions`, {
      data: { action: "add-note", body: newBody, visibility: "INTERNAL", idempotencyKey: randomUUID() }
    });
    expect(saved.status(), await saved.text()).toBe(201);
    const note = await db.customerNote.findUniqueOrThrow({ where: { id: (await saved.json()).noteId } });

    await page.reload();
    const newTime = activity.getByRole("listitem").filter({ hasText: newBody }).locator("time");
    await expect(newTime).toHaveAttribute("datetime", note.createdAt.toISOString());
    await expect(newTime).toHaveText(`${new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short"
    }).format(note.createdAt)} Central`);
    await expect(oldTime).toHaveAttribute("datetime", legacyTime.toISOString());
  } finally {
    await db.customer.deleteMany({ where: { id: customerId } });
    await db.$disconnect();
  }
});
