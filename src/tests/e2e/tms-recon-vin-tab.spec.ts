import { expect, test } from "@playwright/test";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

test.skip(process.env.TMS_RECON_TEST_MODE !== "LIVE", "Requires isolated Recon preview");
test("Tab checks a complete VIN without trapping keyboard focus or creating records", async ({ page }) => {
  test.setTimeout(120_000);
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  if (db.hostname !== "127.0.0.1" || db.pathname !== "/tms_recon_test" || app.hostname !== "127.0.0.1" || !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw Error("Synthetic review required");
  const login = await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } });
  expect(login.ok()).toBe(true);
  const href = "/vehicles/repair-orders?intakeSource=WALK_IN";
  await prepareIsolatedRepairWorkday(page, href);
  await page.goto(href);
  const search = page.getByRole("searchbox", { name: "Find customer, vehicle, or appointment" });
  const add = page.getByRole("region", { name: "Add vehicle from VIN" });
  const vins = ["1HGCM82633A771234", "1HGCM82633A771235", "1HGCM82633A771236"];
  const requests: string[] = [];
  let releaseOld!: () => void;
  const oldResponse = new Promise<void>((resolve) => { releaseOld = resolve; });
  const preview = (vin: string, make: string) => ({
    identity: { vin, validationSource: "NHTSA_VPIC", vinState: "VALID" },
    potentialDuplicate: null,
    decode: { provider: "NHTSA_VPIC", retrievedAt: "2026-12-26T12:00:00.000Z", warnings: [], decoded: { make, model: "Accord", modelYear: 2003 } },
  });
  await page.route("**/api/inventory-console/workflows/add-vehicle/preview", async (route) => {
    const { vin } = route.request().postDataJSON();
    requests.push(vin);
    if (vin === vins[0]) await oldResponse;
    if (vin === vins[2]) {
      await route.fulfill({ json: { identity: { vin, validationSource: "ISO_3779_CHECK_DIGIT_V1", vinState: "VALID" }, potentialDuplicate: null, decode: null, decodeUnavailable: { message: "NHTSA temporarily unavailable. Enter year, make, and model." } } });
      return;
    }
    await route.fulfill({ json: preview(vin, vin === vins[0] ? "STALE" : "HONDA") });
  });
  await search.fill("Honda Pilot");
  await search.press("Tab");
  await expect(search).not.toBeFocused();
  await search.fill("1HGCM82633A");
  await search.press("Tab");
  expect(requests).toHaveLength(0);
  await search.fill(vins[0]);
  await search.press("Tab");
  await expect.poll(() => requests).toEqual([vins[0]]);
  await expect(search).not.toBeFocused();
  await search.fill(vins[1]);
  await search.press("Tab");
  await expect(add.getByRole("textbox", { name: "Make", exact: true })).toHaveValue("HONDA");
  const staleResponse = page.waitForResponse(response => response.url().endsWith("/add-vehicle/preview") && response.request().postDataJSON().vin === vins[0]);
  releaseOld();
  await staleResponse;
  await expect(add.getByRole("textbox", { name: "Make", exact: true })).toHaveValue("HONDA");
  await search.focus();
  await search.press("Tab");
  expect(requests).toEqual(vins.slice(0, 2));
  await expect(add.getByRole("button", { name: "Confirm, Add & Select Vehicle" })).toBeDisabled();
  await search.fill(vins[2]);
  await search.press("Tab");
  await expect(add.getByText(/VIN validated.*manual details required/)).toBeVisible();
  await expect(add.getByRole("textbox", { name: "Make", exact: true })).toHaveValue("");
  await expect(add.getByRole("button", { name: "Confirm, Add & Select Vehicle" })).toBeDisabled();
});
