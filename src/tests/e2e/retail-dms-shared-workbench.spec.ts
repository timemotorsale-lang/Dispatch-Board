import { expect, test } from "@playwright/test";

const target = "retail-dms-preview-cash";

test("coordinator edits a shared cash deal and prepares a reviewed handoff", async ({ page, baseURL }) => {
  test.skip(process.env.RETAIL_DMS_SHARED_EDITOR_E2E !== "1" || !baseURL || new URL(baseURL).hostname !== "127.0.0.1",
    "Use the synthetic local Retail DMS preview with shared cash editing enabled.");
  const login = await page.request.post("/api/auth/login", { data: { email: "avery.ops@local.test", password: "dispatch123!" } });
  expect(login.ok()).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/retail/deals/" + target);
  await expect(page.getByRole("heading", { name: "Synthetic Retail Preview Buyer" })).toBeVisible();
  const price = page.getByLabel("Selling price", { exact: true });
  const before = await price.inputValue();
  const revision = await page.request.get("/api/retail/cash-terms/" + target).then(response => response.json());
  const changed = (Number(before) + 1).toFixed(2);
  const handoff = page.getByLabel("Review and edit the handoff before sharing");
  const prepare = page.getByText("Prepare internal handoff", { exact: true });
  try {
    await prepare.focus();
    await page.keyboard.press("Enter");
    await handoff.fill("Reviewed staff note");
    await price.fill(changed);
    const saved = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().includes("/api/retail/cash-terms/"));
    await page.getByRole("button", { name: "Save cash terms" }).click();
    expect((await saved).ok()).toBeTruthy();
    await expect.poll(async () => {
      const result = await page.request.get("/api/retail/cash-terms/" + target);
      return (await result.json()).revision;
    }).toBe(revision.revision + 1);
    await expect(handoff).not.toHaveValue("Reviewed staff note");
    await page.reload();
    expect(Number(await price.inputValue())).toBe(Number(changed));
    await expect(page.getByRole("button", { name: "Review verified payments" })).toHaveCount(0);
    await prepare.click();
    await handoff.fill("Reviewed updated note");
    await page.getByRole("button", { name: "Copy reviewed handoff" }).click();
    await expect(page.getByRole("status").filter({ hasText: /copied|manually/i })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  } finally {
    // Restore the isolated preview terms if the recorded change is still the latest revision.
    const fresh = await page.request.get("/api/retail/cash-terms/" + target).then(response => response.json());
    if (fresh.revision === revision.revision + 1 && Number(fresh.fields.sellingPrice) === Number(changed)) {
      const restored = await page.request.patch("/api/retail/cash-terms/" + target, { headers: { origin: baseURL! },
        data: { revision: fresh.revision, fields: { sellingPrice: before } } });
      expect(restored.ok()).toBeTruthy();
    }
  }
});
