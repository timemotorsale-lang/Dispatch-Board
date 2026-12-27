import { expandReconCard } from "./helpers/expand-recon-card";
import { expect as playwrightExpect, test } from "@playwright/test";
import { runComplexReconScenario } from "../helpers/tms-recon-complex-scenario";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

// Match the companion lifecycle journeys: page action timeouts do not govern
// locator assertions during cold webpack route compilation.
const expect = playwrightExpect.configure({ timeout: 30_000 });

test.skip(process.env.TMS_RECON_TEST_MODE !== "LIVE", "Requires isolated TMS Recon LIVE preview.");
test.setTimeout(540_000);

test("the same synthetic repair preserves partial and revised approval, parts custody, vendor return and QC rework across TMS Recon and Classic", async ({page}, testInfo) => {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  const schema = "dispatch_board_e2e_tms_recon_m2visual";
  if (db.hostname !== "127.0.0.1" || db.port !== "55617" || db.pathname !== "/tms_recon_test" || db.searchParams.get("schema") !== schema || app.origin !== "http://127.0.0.1:55619") throw new Error("Requires the isolated synthetic browser database and preview.");
  page.setDefaultTimeout(30_000);
  const login = await page.request.post("/api/auth/login", {data:{email:"morgan.manager@local.test",password:"dispatch123!"}});
  expect(login.ok(), await login.text()).toBe(true);
  await prepareIsolatedRepairWorkday(page, "/recon-board");
  const seen: string[] = [];
  await runComplexReconScenario(expect, {
    schema,
    request: async (path, data) => {
      const response = await page.request.post(path, {data, timeout:60_000});
      if (!response.ok()) {
        const raw = await response.text();
        let message = raw;
        try { const parsed = JSON.parse(raw); if (typeof parsed.error === "string") message = parsed.error; } catch { /* retain response */ }
        if (![400,403,409,422].includes(response.status())) throw new Error(`Unexpected HTTP ${response.status()} ${path} ${String(data.action ?? "")}: ${message}`);
        throw new Error(message);
      }
      return response.json();
    },
    checkpoint: async (stage, {tag,repairOrderId,repairOrderNumber}) => {
      await page.goto(`/recon-board?q=${encodeURIComponent(tag)}`, {waitUntil:"domcontentloaded", timeout:60_000});
      const card = page.getByTestId(`recon-card-${repairOrderId}`);
      await expect(card).toHaveCount(1);
      await expandReconCard(card);
      await expect(card).toContainText(repairOrderNumber);
      await expandReconCard(card);
      await expect(card.getByText("Exit confirmed", {exact:true})).toHaveCount(0);
      await expandReconCard(card);
      const details = async () => { await card.getByText("Details", {exact:true}).click(); await expect(card.locator("details").first()).toHaveAttribute("open", ""); };
      const parts = async () => {
        await details();
        await expandReconCard(card);
        await card.getByRole("link", {name:"Parts Operations", exact:true}).click();
        await expect(page).toHaveURL(url => url.pathname === "/vehicles/repair-workbench" && url.searchParams.get("repairOrderId") === repairOrderId && url.searchParams.get("tool") === "partsOperations");
        const navigation = page.getByLabel("Parts tasks", {exact:true});
        await expect(navigation).toBeVisible();
        expect(new URL(page.url()).searchParams.get("repairOrderId")).toBe(repairOrderId);
        expect(new URL(page.url()).searchParams.get("returnTo")).toContain(tag);
        await expect(navigation.locator("a,button")).toHaveText(["Needed parts","Parts search workbook","Buy & receive","Use & return"]);
        return navigation;
      };
      if (stage === "created") {
        await expandReconCard(card);
        await card.getByRole("link", {name:"Open in Classic", exact:true}).click();
        await expect(page).toHaveURL(url => url.pathname === "/vehicles/repair-workbench" && url.searchParams.get("repairOrderId") === repairOrderId);
        await expect(page.getByRole("heading", {name:"Repair Workbench"})).toBeVisible();
        expect(new URL(page.url()).searchParams.get("repairOrderId")).toBe(repairOrderId);
        expect(new URL(page.url()).searchParams.get("returnTo")).toContain(tag);
      } else if (stage === "partial") {
        await expandReconCard(card);
        await expect(card.getByText("Partial approval", {exact:true})).toBeVisible();
      } else if (stage === "parts-wait") {
        await expandReconCard(card);
        await expect(card.getByText("Parts wait", {exact:true})).toBeVisible();
        await parts();
      } else if (stage === "parts-ready") {
        await expandReconCard(card);
        await expect(card.getByText("Parts wait", {exact:true})).toHaveCount(0);
      } else if (stage === "revision-pending") {
        await expandReconCard(card);
        await expect(card.getByText("Approval pending", {exact:true})).toBeVisible();
        await details();
        await expandReconCard(card);
        await expect(card.getByRole("link", {name:"Review approval v2", exact:true})).toBeVisible();
      } else if (stage === "returned-part") {
        const navigation = await parts();
        await navigation.getByRole("link", {name:"Use & return", exact:true}).click();
        await expect(page).toHaveURL(url => url.pathname === "/vehicles/service-close-parts" && url.searchParams.get("repairOrderId") === repairOrderId && url.searchParams.get("action") === "return");
        await expect(page.getByRole("region", {name:"Use or return received parts", exact:true})).toBeVisible();
        await expect(page.getByText("Parts purchases unavailable", {exact:true})).toHaveCount(0);
        await expect(page.getByText("Use & return", {exact:true}).first()).toBeVisible();
        await page.screenshot({path:testInfo.outputPath("returned-part.png"), fullPage:true});
      } else if (stage === "vendor-pending") {
        await details();
        await expandReconCard(card);
        await expect(card.locator("li").filter({hasText:/Waiting vendor/}).first()).toBeVisible();
      } else if (stage === "vendor-returned") {
        await details();
        await expandReconCard(card);
        await expect(card.locator("li").filter({hasText:/Waiting vendor/})).toHaveCount(0);
      } else if (stage === "qc-failed") {
        await details();
        await expandReconCard(card);
        await expect(card.locator("dd").filter({hasText:/Failed/})).toBeVisible();
        await page.screenshot({path:testInfo.outputPath("qc-failed.png"), fullPage:true});
      } else if (stage === "qc-reworked") {
        await details();
        await expandReconCard(card);
        await expect(card.locator("dd").filter({hasText:/Failed/})).toHaveCount(0);
      }
      seen.push(stage); console.log(`Verified ${stage}`);
    },
  });
  expect(seen).toEqual(["created","partial","parts-wait","parts-ready","revision-pending","returned-part","vendor-pending","vendor-returned","qc-failed","qc-reworked"]);
});
