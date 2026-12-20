import { test, expect } from "@playwright/test";

test("saved deal restores work and the optional dealer warranty choice", async ({ page }) => {
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: { error: "Operating rhythm is outside this saved-deal fixture." } }));
  let saved: Record<string, unknown> | null = null;
  await page.route("**/api/crm/v1/deal-drafts*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      saved = { ...body, revision: body.revision + 1, updatedAt: new Date().toISOString() };
      await route.fulfill({ json: saved });
    } else {
      await route.fulfill({ json: url.searchParams.has("id") ? saved : saved ? [saved] : [] });
    }
  });
  await page.goto("/login");
  await page.getByLabel("Email").fill("morgan.manager@local.test");
  await page.getByLabel("Password", { exact: true }).fill("dispatch123!");
  const login = page.waitForResponse((response) => response.url().endsWith("/api/auth/login"));
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await login).ok()).toBe(true);
  await page.goto("/crm-next/deals/start");
  const toolbar = page.getByRole("region", { name: "Saved deal drafts" });
  await expect(toolbar.getByRole("button", { name: "New deal", exact: true })).toBeEnabled();
  await page.getByText("Choose or change revenue pathway", { exact: true }).click();
  await page.getByRole("button", { name: /^BHPH/ }).click();
  await page.getByRole("tab", { name: "Terms & Payments", exact: true }).click();
  await page.getByLabel("Make", { exact: true }).fill("Chevrolet");
  await page.getByLabel("Down payment", { exact: true }).fill("$2000");
  await page.getByLabel("Income proof", { exact: true }).fill("Verified paystub");
  await page.getByLabel(/^Dealer warrantyOffer/).selectOption("NOT_OFFERED");
  await page.getByRole("button", { name: "Open BHPH packet" }).click();
  await page.getByRole("button", { name: "Prepare required forms" }).click();
  await expect(page.getByText("9/9", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await toolbar.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(toolbar.getByRole("status")).toContainText("Draft saved");
  await page.goto(`/crm-next/deals/start?draftId=${encodeURIComponent(String(saved!.id))}`);
  await expect(toolbar.getByRole("status")).toContainText("Saved deal reopened");
  await page.getByRole("tab", { name: "Terms & Payments", exact: true }).click();
  await expect(page.getByLabel("Make", { exact: true })).toHaveValue("Chevrolet");
  await expect(page.getByLabel("Down payment", { exact: true })).toHaveValue("$2000");
  await expect(page.getByLabel("Income proof", { exact: true })).toHaveValue("Verified paystub");
  await expect(page.getByLabel(/^Dealer warrantyOffer/)).toHaveValue("NOT_OFFERED");
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await page.getByLabel("Make", { exact: true }).boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath("draft-resume-mobile.png") });
  await page.getByRole("button", { name: "Open BHPH packet" }).click();
  await expect(page.getByText("9/9", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByLabel(/^Dealer warrantyOffer/).selectOption("OFFERED");
  await page.getByRole("button", { name: "Open BHPH packet" }).click();
  await page.getByRole("button", { name: "Prepare required forms" }).click();
  await expect(page.getByText("10/10", { exact: true })).toBeVisible();
});

test("outside finance edits amounts inline and restores selections without duplicating charges", async ({ page }) => {
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: { error: "Operating rhythm is outside this saved-deal fixture." } }));
  let saved: Record<string, unknown> | null = null;
  await page.route("**/api/crm/v1/deal-drafts*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      saved = { ...body, revision: body.revision + 1, updatedAt: new Date().toISOString() };
      await route.fulfill({ json: saved });
    } else {
      await route.fulfill({ json: url.searchParams.has("id") ? saved : saved ? [saved] : [] });
    }
  });
  await page.goto("/login");
  await page.getByLabel("Email").fill("morgan.manager@local.test");
  await page.getByLabel("Password", { exact: true }).fill("dispatch123!");
  const login = page.waitForResponse(response => response.url().endsWith("/api/auth/login"));
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await login).ok()).toBe(true);
  await page.goto("/crm-next/deals/start?new=1&pathway=outside-finance-one-pay&section=terms");
  const toolbar = page.getByRole("region", { name: "Saved deal drafts" });
  await expect(toolbar.getByRole("button", { name: "New deal", exact: true })).toBeEnabled();
  const government = page.locator("#outside-government-fees");
  await government.locator(":scope > summary").click();
  await government.getByText("Choose government fees", { exact: false }).click();
  const title = government.getByRole("textbox", { name: "Amount for Title / transfer fees" });
  const registration = government.getByRole("textbox", { name: "Amount for Registration / tabs" });
  const titleSelected = government.getByRole("checkbox", { name: "Select Title / transfer fees" });
  const registrationSelected = government.getByRole("checkbox", { name: "Select Registration / tabs" });
  await titleSelected.check();
  await expect(title).toHaveValue("8.25");
  await title.fill("11.50");
  await registration.fill("123.45");
  await expect(registrationSelected).toBeChecked();
  await expect(titleSelected).toBeChecked();
  await expect(government.locator(":scope > summary")).toContainText("$134.95");
  await titleSelected.uncheck();
  await expect(title).toHaveValue("");
  await expect(government.locator(":scope > summary")).toContainText("$123.45");
  await title.fill("9.50");
  await expect(titleSelected).toBeChecked();
  await expect(government.locator(":scope > summary")).toContainText("$132.95");
  await toolbar.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(toolbar.getByRole("status")).toContainText("Draft saved");
  await page.goto(`/crm-next/deals/start?draftId=${encodeURIComponent(String(saved!.id))}&section=terms`);
  await expect(toolbar.getByRole("status")).toContainText("Saved deal reopened");
  await government.locator(":scope > summary").click();
  await government.getByText("Choose government fees", { exact: false }).click();
  await expect(title).toHaveValue("9.50");
  await expect(registration).toHaveValue("123.45");
  await expect(registrationSelected).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await registration.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
});

test("outside finance decodes VIN on Tab, keeps one stock field, and restores vehicle facts", async ({ page }) => {
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: { error: "Operating rhythm is outside this fixture." } }));
  let saved: Record<string, unknown> | null = null;
  await page.route("**/api/crm/v1/deal-drafts*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      saved = { ...body, revision: body.revision + 1, updatedAt: new Date().toISOString() };
      await route.fulfill({ json: saved });
    } else await route.fulfill({ json: url.searchParams.has("id") ? saved : saved ? [saved] : [] });
  });
  const vin = "1HGCM82633A004352";
  let decodeRequests = 0;
  await page.route("**/api/crm/v1/vehicle-decode", async route => {
    decodeRequests++;
    expect(route.request().postDataJSON().vin).toBe(vin);
    await route.fulfill({ json: { vin, candidates: [], totalMatches: 0, specifications: {}, warnings: [], retrievedAt: new Date().toISOString(), provider: "NHTSA_VPIC", proposals: [
      { field: "stockNumber", label: "Stock number", value: "004352", source: "VIN suffix" }, { field: "year", label: "Year", value: "2003", source: "NHTSA vPIC" }, { field: "make", label: "Make", value: "Honda", source: "NHTSA vPIC" }, { field: "model", label: "Model", value: "Accord", source: "NHTSA vPIC" }, { field: "trim", label: "Trim", value: "EX", source: "NHTSA vPIC" }
    ] } });
  });
  await page.goto("/login");
  await page.getByLabel("Email").fill("morgan.manager@local.test");
  await page.getByLabel("Password", { exact: true }).fill("dispatch123!");
  const login = page.waitForResponse(response => response.url().endsWith("/api/auth/login"));
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await login).ok()).toBe(true);
  await page.goto("/crm-next/deals/start?new=1&pathway=outside-finance-one-pay&section=terms");
  const toolbar = page.getByRole("region", { name: "Saved deal drafts" });
  await expect(toolbar.getByRole("button", { name: "New deal", exact: true })).toBeEnabled();
  const vehicle = page.locator("#outside-vehicle");
  await vehicle.locator(":scope > summary").click();
  const vinField = vehicle.getByLabel("VIN", { exact: true });
  const stock = vehicle.getByLabel("Stock no.", { exact: true });
  await expect(vehicle.getByLabel("Vehicle / stock #", { exact: true })).toHaveCount(0);
  await expect(stock).toHaveCount(1);
  await vinField.fill("12345");
  await vinField.press("Tab");
  expect(decodeRequests).toBe(0);
  await vinField.fill(vin.toLowerCase());
  await vinField.press("Tab");
  await expect(stock).toBeFocused();
  await expect(vehicle.getByLabel("Make", { exact: true })).toHaveValue("Honda");
  await expect(vehicle.getByLabel("Year", { exact: true })).toHaveValue("2003");
  await expect(vehicle.getByLabel("Model", { exact: true })).toHaveValue("Accord");
  await expect(vehicle.getByLabel("Trim", { exact: true })).toHaveValue("EX");
  await expect(stock).toHaveValue("004352");
  await expect(vehicle.getByLabel("Mileage", { exact: true })).toHaveValue("");
  expect(decodeRequests).toBe(1);
  await stock.fill("CUSTOM-STOCK");
  await toolbar.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(toolbar.getByRole("status")).toContainText("Draft saved");
  await page.goto(`/crm-next/deals/start?draftId=${encodeURIComponent(String(saved!.id))}&section=terms`);
  await expect(toolbar.getByRole("status")).toContainText("Saved deal reopened");
  await vehicle.locator(":scope > summary").click();
  await expect(vinField).toHaveValue(vin);
  await expect(stock).toHaveValue("CUSTOM-STOCK");
  await expect(vehicle.getByLabel("Make", { exact: true })).toHaveValue("Honda");
});
