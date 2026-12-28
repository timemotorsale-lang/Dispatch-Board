import { expandReconCard } from "./helpers/expand-recon-card";
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { prisma } from "@/server/db/client";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

const mode = process.env.TMS_RECON_TEST_MODE;
test.skip(mode !== "LIVE" && mode !== "OFF", "Requires explicit isolated TMS Recon test mode.");
test.use({ screenshot: "only-on-failure" });
test.setTimeout(240_000);

function assertIsolation() {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  if (!["postgres:", "postgresql:"].includes(db.protocol) || db.hostname !== "127.0.0.1" ||
    app.hostname !== "127.0.0.1" || !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) {
    throw new Error("TMS Recon M2 browser tests require a disposable local schema and preview.");
  }
}
async function login(page: Page, email: string) {
  const result = await page.request.post("/api/auth/login", { data: { email, password: "dispatch123!" } });
  expect(result.ok(), await result.text()).toBe(true);
}
const site = { organizationId: location.organizationId, locationId: location.id };

async function seedScope(managerId: string, mechanicId: string, withFiller = true) {
  const tag = `M2-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  const before = new Date(now.getTime() - 86_400_000);
  const after = new Date(now.getTime() + 86_400_000 * 3);
  const customer = await prisma.customer.create({ data: {
    organizationId: site.organizationId, customerNumber: tag, displayName: `Synthetic Orchid ${tag}`,
  } });
  // A synthetic VIN-shaped identifier (fictitious WMI); the test does not call any decoder.
  const vin = `1ZZTESTA0X${String(Math.floor(Math.random() * 10_000_000)).padStart(7, "0")}`;
  const vehicle = await prisma.vehicle.create({ data: {
    organizationId: site.organizationId, vehicleNumber: tag, stockNumber: `STOCK-${tag}`, vin,
    vinState: "LEGACY_UNVERIFIED", vinValidationSource: "SYNTHETIC_E2E", year: 2019, make: "Honda", model: "Pilot",
  } });
  const fillerVehicle = await prisma.vehicle.create({ data: {
    organizationId: site.organizationId, vehicleNumber: `${tag}-FILL`, year: 2010, make: "Toyota", model: "Camry",
    vinState: "NON_VIN_EXCEPTION", nonVinReason: "Synthetic M2 pagination fixture", vinValidationSource: "SYNTHETIC_E2E",
  } });
  const fillerCustomer = await prisma.customer.create({ data: {
    organizationId: site.organizationId, customerNumber: `${tag}-FILL`, displayName: `Synthetic pagination customer ${tag}`,
  } });
  // More than one page of higher-priority orders ensures the target cannot be found by filtering only page 1.
  const filler = Array.from({ length: withFiller ? 105 : 0 }, (_, i) => ({ id: randomUUID(), number: `${tag}-FILL-${i}`, visitId: randomUUID() }));
  const fillerIntake = { ...site, vehicleId: fillerVehicle.id, customerId: fillerCustomer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" } as const;
  if (filler.length) await prisma.serviceVisit.createMany({ data: filler.map(row => ({
    id: row.visitId, ...fillerIntake, arrivedAt: before, concernSummary: "Synthetic pagination filler", consentStatus: "NOT_REQUIRED",
    transportMode: "DROP_OFF", createdByUserId: managerId,
  })) });
  if (filler.length) await prisma.repairOrder.createMany({ data: filler.map(row => ({
    id: row.id, ...fillerIntake, serviceVisitId: row.visitId, repairOrderNumber: row.number, openedAt: before,
    stageStartedAt: before, targetAt: before, ownerUserId: managerId, nextAction: "Synthetic pagination filler",
  })) });
  const restrictedSite = await prisma.location.create({ data: {
    organizationId: site.organizationId, code: `${tag}-OTHER`, name: "Synthetic M2 denied store", timezone: "America/Chicago", city: "Test City", region: "MN",
  } });
  await prisma.vehicleCapabilityGrant.create({ data: {
    organizationId: site.organizationId, locationId: restrictedSite.id, userId: mechanicId, capability: "REPAIR_ORDER_VIEW",
    effect: "DENY", constraints: {}, validFrom: before,
  } });
  // The same existing canonical policy checks a mechanic's explicit repair-management grant.
  if (!await prisma.vehicleCapabilityGrant.findFirst({ where: { ...site, userId: mechanicId, capability: "REPAIR_ORDER_MANAGE" } })) {
    await prisma.vehicleCapabilityGrant.create({ data: { ...site, userId: mechanicId, capability: "REPAIR_ORDER_MANAGE", effect: "ALLOW", constraints: {}, validFrom: before } });
  }
  for (const code of ["VEHICLE_OPERATIONS_MASTER", "SHOP_OPERATIONS", "PARTS_OPERATIONS", "RETAIL_INVENTORY"]) {
    if (!await prisma.vehicleOperationsFeatureFlag.findFirst({ where: { ...site, code } })) {
      await prisma.vehicleOperationsFeatureFlag.create({ data: { ...site, code, mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } });
    }
  }
  const intake = { ...site, vehicleId: vehicle.id, customerId: customer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" } as const;
  async function order(suffix: string, ownerUserId: string, locationId: string = site.locationId) {
    const visit = await prisma.serviceVisit.create({ data: {
      ...intake, locationId, arrivedAt: before, promisedAt: suffix === "TARGET" ? after : null, concernSummary: "Synthetic M2 operation", consentStatus: "NOT_REQUIRED",
      transportMode: "DROP_OFF", createdByUserId: managerId,
    } });
    return prisma.repairOrder.create({ data: {
      ...intake, locationId, serviceVisitId: visit.id, repairOrderNumber: `${tag}-${suffix}`, openedAt: before,
      stageStartedAt: before, stage: "DIAGNOSIS", targetAt: after, ownerUserId, nextAction: "Synthetic M2 diagnosis",
    } });
  }
  const target = await order("TARGET", mechanicId);
  const otherOwner = await order("OTHER-OWNER", managerId);
  const restricted = await order("DENIED", mechanicId, restrictedSite.id);

  // A complete pre-existing diagnosis snapshot is deliberately seeded in the disposable schema.
  // The *transition itself* must be performed by the same canonical authorized command used in Classic.
  const lifecycle = await prisma.shopReconLifecycle.create({ data: {
    ...site, repairOrderId: target.id, stage: "DIAGNOSIS", operatingState: "ACTIVE", stageStartedAt: before,
    ownerUserId: mechanicId, zoneCode: "Z04_DIAGNOSTIC", targetAt: after, nextAction: "Review diagnostic evidence",
    blockerCodes: [], version: 2, scopeVersion: 1, lastSavedByUserId: mechanicId, lastSavedAt: before,
  } });
  await prisma.enterpriseAggregateVersion.create({ data: {
    ...site, domain: "SHOP_RECON", subjectType: "SHOP_RECON_LIFECYCLE", subjectId: target.id, version: 2,
  } });
  const draft = await prisma.shopReconStageDraft.create({ data: {
    organizationId: site.organizationId, lifecycleId: lifecycle.id, repairOrderId: target.id, stage: "DIAGNOSIS", scopeVersion: 1, revision: 1,
    checklist: { item_1: true, item_2: true, item_3: true, item_4: true, item_5: true },
    formData: {
      diagnosticEvidenceReviewed: true, diagnosticAssistInspectionPerformed: true, diagnosticTestDriveOrStaticCheckCompleted: true,
      diagnosticDispositionSelected: true, diagnosticNextStepControlled: true, diagnosticDisposition: "Possible repair needed",
      diagnosticNotes: "Synthetic evidenced diagnosis to use the canonical next-stage command",
    },
    evidence: ["Synthetic diagnostic assist", "Synthetic versioned diagnosis"], savedByUserId: mechanicId,
    savedAt: before, reason: "Synthetic test fixture",
  } });
  const diagnostic = await prisma.repairDiagnosisVersion.create({ data: {
    organizationId: site.organizationId, repairOrderId: target.id, version: 1, concern: "Synthetic diagnosis",
    symptoms: ["Synthetic symptom"], tests: ["Synthetic inspection"], evidence: ["Synthetic measurement"], cause: "Synthetic cause",
    uncertainty: "LOW", recommendation: "Synthetic repair plan", proposedCorrection: "Synthetic repair", technicianUserId: mechanicId, diagnosedAt: before,
  } });
  await prisma.shopReconStageEvidence.create({ data: {
    organizationId: site.organizationId, lifecycleId: lifecycle.id, repairOrderId: target.id, stage: "DIAGNOSIS", scopeVersion: 1, version: 1,
    payload: { draftId: draft.id, diagnosisId: diagnostic.id }, sourceReferences: [diagnostic.id], publishedByUserId: mechanicId,
    publishedAt: before, reason: "Synthetic published operational evidence",
  } });
  return { tag, target, otherOwner, restricted, lifecycle, vehicle, customer, vin };
}

function boardPath(params: Record<string, string>) {
  return `/recon-board?${new URLSearchParams({view:"board",...params})}`;
}
function cardFor(page: Page, id: string) { return page.getByTestId(`recon-card-${id}`); }
// Native mouse drag with both ends positioned before pressing the button. A tall
// board cell can otherwise scroll the source out of view during dragTo's implicit
// target scrolling. Verify the actual drag session and highlight before dropping.
async function dragCardToCell(page: Page, card: Locator, cell: Locator, eligibility: "eligible" | "unavailable") {
  await card.evaluate(element => element.scrollIntoView({ block: "center", inline: "nearest" }));
  const grip = card.getByLabel("Drag to next step", { exact: true });
  await expect(grip).toBeVisible();
  const target = cell.locator(":scope > div").first(); // Column label, not the center of a potentially tall column.
  await target.hover();
  await grip.hover();
  const from = await grip.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error("Drag grip or destination is not visible");
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  const viewport = page.viewportSize()!;
  expect([start, end].every(p => p.x > 0 && p.x < viewport.width && p.y > 0 && p.y < viewport.height)).toBe(true);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    await page.mouse.move(start.x - 18, start.y, { steps: 5 });
    await expect(card).toHaveAttribute("data-dragging", "true");
    await expect(cell).toHaveAttribute("data-drop-target", eligibility);
    await page.mouse.move(end.x, end.y, { steps: 12 });
    // Chromium needs a subsequent move over the destination to deliver dragover.
    await page.mouse.move(end.x + 1, end.y);
    await expect(cell).toHaveAttribute("data-drop-hover", "true");
  } finally {
    await page.mouse.up();
  }
}

test("M2 full-scope search, role-safe filters and Classic round trip", async ({ page }, testInfo) => {
  test.skip(mode !== "LIVE", "Requires independent LIVE launch.");
  assertIsolation();
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const mechanic = await prisma.user.findUniqueOrThrow({ where: { email: "casey.mechanic@local.test" } });
  const fixture = await seedScope(manager.id, mechanic.id);
  await login(page, manager.email);
  await prepareIsolatedRepairWorkday(page, "/recon-board");
  await page.goto("/recon-board");
  expect(Number(await page.getByTestId("recon-total-count").innerText())).toBeGreaterThan(100);
  await expect(cardFor(page, fixture.target.id)).toHaveCount(0);

  const search = page.getByTestId("recon-board").getByLabel("Search", { exact: true });
  await search.fill(fixture.vehicle.stockNumber!);
  await page.getByTestId("recon-board").getByRole("button", { name: "Search", exact: true }).click();
  await expect(cardFor(page, fixture.target.id)).toBeVisible();
  await expect(cardFor(page, fixture.otherOwner.id)).toBeVisible();
  await expect(cardFor(page, fixture.restricted.id)).toBeVisible();
  await expect(page).toHaveURL(/\/recon-board\/search\?/);
  await expect(page.getByRole("region",{name:"Repair order search results"})).toBeVisible();
  await expect(page.getByTestId("recon-total-count")).toHaveText("3");
  // Customer Shop is a server-enforced scope, not a user-selected inventory filter.
  await page.goto("/recon-board/customer-shop?" + new URLSearchParams({q:fixture.vehicle.stockNumber!,vehicleType:"INVENTORY_RECON",view:"list"}));
  await expect(page.getByTestId("recon-total-count")).toHaveText("3");
  await expect(cardFor(page,fixture.target.id)).toBeVisible();
  await expect(page.getByRole("link",{name:"New customer intake"})).toHaveAttribute("href",/intakeSource=WALK_IN/);
  await expect(page.getByRole("link",{name:"Clear",exact:true})).toHaveAttribute("href",/^\/recon-board\/customer-shop\?/);
  await page.goto("/recon-board/search?" + new URLSearchParams({q:fixture.vehicle.stockNumber!,view:"list"}));
  const resultCard=cardFor(page,fixture.target.id);
  await expect(resultCard).toContainText(fixture.vin.slice(-6));
  // Personal presentation preference persists after reload, never hides identity/action.
  const beforeMenu=await resultCard.boundingBox();
  await page.getByRole("button",{name:"Columns",exact:true}).click();
  expect(await resultCard.boundingBox()).toEqual(beforeMenu);
  await page.getByRole("checkbox",{name:"Owner",exact:true}).uncheck();
  await expect(resultCard.locator('[data-list-column="owner"]')).toHaveCount(0);
  await expect(resultCard).toContainText(fixture.vin.slice(-6));
  await page.reload();
  await expect(resultCard.locator('[data-list-column="owner"]')).toHaveCount(0);
  await page.getByRole("button",{name:"Columns",exact:true}).click();
  await expect(page.getByRole("checkbox",{name:"Owner",exact:true})).not.toBeChecked();
  await page.getByRole("button",{name:"Reset columns",exact:true}).click();
  await expect(resultCard.locator('[data-list-column="owner"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("checkbox",{name:"Owner",exact:true})).not.toBeVisible();

  await resultCard.getByRole("link",{name:"Open RO",exact:true}).click();
  await expect(page).toHaveURL(url=>url.pathname==="/vehicles/repair-workbench"&&url.searchParams.get("repairOrderId")===fixture.target.id,{timeout:60000});
  await page.getByRole("link",{name:/Back to TMS Shop & Recon/}).first().click();
  // The cold CI dev server can compile workbench background routes during this return.
  await expect(page).toHaveURL(url=>url.pathname==="/recon-board/search"&&url.searchParams.get("q")===fixture.vehicle.stockNumber,{timeout:60000});
  await expect(resultCard).toBeVisible();
  await page.goto(boardPath({q:fixture.vehicle.stockNumber!,mine:"1",view:"list"}));
  await expect(page.getByRole("region",{name:"Repair order list"})).toBeVisible();
  await expect(page.getByRole("region",{name:"My Work priority queue"})).toHaveCount(0);
  await page.goto(boardPath({q:fixture.vehicle.stockNumber!,view:"list",vehicleType:"CUSTOMER_REPAIR"}));
  await expect(page.getByRole("region",{name:"Repair order list"})).toBeVisible();
  // A filtered dashboard count must open the exact same population on its own page.
  const filteredBoard=boardPath({q:fixture.vehicle.stockNumber!,view:"list",vehicleType:"CUSTOMER_REPAIR"});
  for(const label of ["Open","Needs Attention","Blocked","Overdue","Awaiting approval","Ready to assign","Ready for QC","Completed"]) {
    await page.goto(filteredBoard);
    const metric=page.locator(`[data-metric="${label}"]`);
    const count=await metric.locator("strong").innerText();
    await metric.click();
    await expect(page.getByRole("region",{name:"Repair order work queue"})).toBeVisible();
    await expect(page.getByTestId("recon-total-count")).toHaveText(count);
    await expect(page).toHaveURL(url=>url.pathname==="/recon-board/search"&&url.searchParams.get("q")===fixture.vehicle.stockNumber);
    if(Number(count)===0) await expect(page.getByText("No repair orders match this view.")).toBeVisible();
    await page.getByRole("link",{name:"Back to TMS Shop & Recon",exact:true}).click();
    await expect(page).toHaveURL(url=>url.pathname==="/recon-board"&&url.searchParams.get("view")==="list");
  }
  await page.locator('[data-metric="Open"]').click();
  await expect(page.getByRole("region",{name:"Repair order work queue"})).toBeVisible();
  await expect(resultCard).toBeVisible();
  await resultCard.getByRole("link",{name:"Open RO",exact:true}).click();
  await expect(page).toHaveURL(url=>url.pathname==="/vehicles/repair-workbench"&&url.searchParams.get("repairOrderId")===fixture.target.id,{timeout:60000});
  await page.getByRole("link",{name:/Back to TMS Shop & Recon/}).first().click();
  await expect(page).toHaveURL(url=>url.pathname==="/recon-board/search"&&url.searchParams.get("queue")==="open",{timeout:60000});
  await expect(resultCard).toBeVisible();
  await page.getByRole("link",{name:"Back to TMS Shop & Recon",exact:true}).click();
  await expect(page.getByRole("region",{name:"Repair order list"})).toBeVisible();
  const tone=await resultCard.getAttribute("data-tone");
  expect(tone).toBeTruthy();
  await page.locator(`a[data-tone="${tone}"]`).click();
  await expect(page).toHaveURL(url=>url.searchParams.get("queue")===`tone:${tone}`);
  await expect(resultCard).toBeVisible();
  await page.getByRole("link",{name:"Back to TMS Shop & Recon",exact:true}).click();
  await expect(page.getByRole("region",{name:"Repair order list"})).toBeVisible();
  const exceptionNav=page.getByRole("navigation",{name:"Exception groups"});
  for(const name of [/^Approval pending /,/^QC review /]) {
    await page.locator('[data-metric="Needs Attention"]').click();
    const link=exceptionNav.getByRole("link",{name});
    const count=(await link.innerText()).match(/\((\d+)\)/)![1];
    await link.click();
    await expect(page.getByRole("region",{name:"Repair order work queue"})).toBeVisible();
    await expect(page.getByTestId("recon-total-count")).toHaveText(count);
    await page.goto(filteredBoard);
  }
  const stage=page.getByRole("link",{name:/^Check-in work queue/});
  const stageCount=(await stage.innerText()).match(/\d+$/)![0];
  await stage.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("recon-total-count")).toHaveText(stageCount);
  await expect(page.getByRole("region",{name:"Repair order work queue"})).toBeVisible();
  await page.getByRole("link",{name:"Back to TMS Shop & Recon",exact:true}).click();
  await expect(page.getByRole("region",{name:"Repair order list"})).toBeVisible();
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole("link",{name:/^Repair work queue/})).toBeVisible();
  await page.setViewportSize({width:1440,height:900});
  await expect(resultCard.getByRole("button",{name:/^Expand /})).toHaveAttribute("aria-expanded","false");
  await expect(resultCard.getByRole("link",{name:"Open in Classic"})).toHaveCount(0);
  await expandReconCard(resultCard);
  await expect(resultCard.getByRole("link",{name:"Open in Classic"})).toBeVisible();
  await resultCard.getByRole("button",{name:/^Collapse /}).click();
  await expect(resultCard.getByRole("link",{name:"Open in Classic"})).toHaveCount(0);
  await page.setViewportSize({width:390,height:844});
  await expect(resultCard.getByRole("link",{name:"Open RO",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2)).toBe(true);
  await page.setViewportSize({width:1440,height:900});
  for (const query of [fixture.vin, fixture.vin.slice(-7), "2019 Honda Pilot", fixture.customer.displayName]) {
    await page.goto(boardPath({ q: query, lane: "CUSTOMER_REPAIR" }));
    await expect(cardFor(page, fixture.target.id)).toBeVisible();
  }
  await page.goto(boardPath({ q: `${fixture.tag}-FILL`, overdue: "1" }));
  await expect(page.getByTestId("recon-total-count")).toHaveText("105");
  await page.goto(boardPath({ q: fixture.vehicle.stockNumber!, promise: "any" }));
  await expect(cardFor(page, fixture.target.id)).toBeVisible();
  await expect(cardFor(page, fixture.otherOwner.id)).toHaveCount(0);
  await expect(page.getByTestId("recon-total-count")).toHaveText("1");

  await page.goto(boardPath({ q: fixture.vehicle.stockNumber!, lane: "CUSTOMER_REPAIR", column: "CHECK_IN", owner: manager.id, view: "list" }));
  await expect(cardFor(page, fixture.otherOwner.id)).toBeVisible();
  await expect(cardFor(page, fixture.target.id)).toHaveCount(0);
  await expect(page.getByTestId("recon-total-count")).toHaveText("1");
  await expandReconCard(cardFor(page, fixture.otherOwner.id));
  const classicLink = cardFor(page, fixture.otherOwner.id).getByRole("link", { name: "Open in Classic", exact: true });
  const classicUrl = new URL((await classicLink.getAttribute("href"))!, page.url());
  const returned = new URL(classicUrl.searchParams.get("returnTo")!, page.url());
  expect(returned.pathname).toBe("/recon-board");
  for (const [key, value] of Object.entries({ q: fixture.vehicle.stockNumber!, lane: "CUSTOMER_REPAIR", column: "CHECK_IN", owner: manager.id, view: "list", page: "1" })) {
    expect(returned.searchParams.get(key)).toBe(value);
  }
  const intakeMenu = page.getByTestId("recon-board").locator("summary").filter({ hasText: "New repair order" });
  await intakeMenu.click();
  for (const [name, source] of [["Customer intake", "WALK_IN"], ["Inventory intake", "INVENTORY_RECON"]]) {
    const intakeHref = await page.getByTestId("recon-board").getByRole("link", { name, exact: true }).getAttribute("href");
    const intake = new URL(intakeHref!, page.url());
    expect(intake.pathname).toBe("/vehicles/repair-orders");
    expect(intake.searchParams.get("intakeSource")).toBe(source);
    expect(intake.searchParams.get("returnTo")).toBe(classicUrl.searchParams.get("returnTo"));
  }
  await page.screenshot({ path: testInfo.outputPath("m2-desktop-search.png") });
  await intakeMenu.click();
  await classicLink.click();
  await expect(page).toHaveURL(url => url.pathname === "/vehicles/repair-workbench" && url.searchParams.get("repairOrderId") === fixture.otherOwner.id, { timeout: 30000 });
  await page.getByRole("link", { name: /Back to TMS Shop & Recon/ }).first().click();
  await expect(cardFor(page, fixture.otherOwner.id)).toBeVisible({timeout:30000});
  await expect(cardFor(page, fixture.target.id)).toHaveCount(0);

});

test("M2 drag, keyboard alternative, persistence and four appearance/viewport checks", async ({ browser }, testInfo) => {
  test.skip(mode !== "LIVE", "Requires independent LIVE launch.");
  assertIsolation();
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const mechanic = await prisma.user.findUniqueOrThrow({ where: { email: "casey.mechanic@local.test" } });
  const fixture = await seedScope(manager.id, mechanic.id, false);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const mobile = await context.newPage();
    await login(mobile, mechanic.email);
    await prepareIsolatedRepairWorkday(mobile, "/recon-board");
    await mobile.goto(boardPath({ q: fixture.vehicle.stockNumber! }));
    await expect(cardFor(mobile, fixture.target.id)).toBeVisible();
    await expect(cardFor(mobile, fixture.otherOwner.id)).toBeVisible();
    await expect(cardFor(mobile, fixture.restricted.id)).toHaveCount(0);
    await mobile.getByRole("link", { name: "My Work", exact: true }).click();
    await expect(cardFor(mobile, fixture.target.id)).toBeVisible();
    await expect(cardFor(mobile, fixture.otherOwner.id)).toHaveCount(0);
    await expect(cardFor(mobile, fixture.restricted.id)).toHaveCount(0);
    await expect(mobile.getByTestId("recon-total-count")).toHaveText("1");
    await expect(mobile.getByRole("dialog", { name: "Operating rhythm reminder" })).toBeHidden();
    await mobile.screenshot({ path: testInfo.outputPath("m2-desktop-my-work.png") });

    await mobile.getByRole("link", {name:"All vehicles",exact:true}).click();
    const active = cardFor(mobile, fixture.target.id);
    await expect(mobile).toHaveURL(url=>!url.searchParams.has("mine"),{timeout:30000});
    await expect(mobile.getByRole("region",{name:"My Work priority queue"})).toHaveCount(0,{timeout:30000});
    await expect(cardFor(mobile,fixture.otherOwner.id)).toBeVisible({timeout:30000});
    await expect(active).toHaveAttribute("draggable","true",{timeout:30000});
    const initial = await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } });
    expect(initial.stage).toBe("DIAGNOSIS");
    await expandReconCard(active);
    await expect(active).toContainText("Diagnosis");
    const forbiddenDrop = mobile.locator('[aria-label^="Customer Vehicles"][aria-label$="Done"]');
    await dragCardToCell(mobile, active, forbiddenDrop, "unavailable");
    const refusal = mobile.getByTestId("recon-board").getByRole("alert");
    await expect(refusal).toContainText("Move refused");
    await expect(refusal.getByRole("link", { name: "Open resolution" })).toBeVisible();
    await expandReconCard(active);
    await expect(active).toContainText("Diagnosis");
    const endpoint = `/api/recon-board/${fixture.target.id}/transition`;
    const refused = await mobile.request.post(endpoint, { data: {
      expectedVersion: initial.version, fromStage: initial.stage, toStage: "VEHICLE_HANDOVER_SHOP_EXIT", toColumn: "DONE",
      idempotencyKey: randomUUID(), reason: "Synthetic invalid stage skip", returnTo: boardPath({ q: fixture.vehicle.stockNumber!, mine: "1" }),
    } });
    expect(refused.status()).toBe(400);
    expect(await refused.text()).toMatch(/stage|step|transition|move/i);
    const stale = await mobile.request.post(endpoint, { data: {
      expectedVersion: initial.version - 1, fromStage: initial.stage, toStage: "FINDINGS_REPAIR_PLAN", toColumn: "APPROVAL",
      idempotencyKey: randomUUID(), reason: "Synthetic stale version attempt",
    } });
    expect(stale.status()).toBe(409);
    const inaccessible = await mobile.request.post(`/api/recon-board/${fixture.restricted.id}/transition`, { data: {
      expectedVersion: 1, fromStage: "INSPECTION_CONCERN_VERIFICATION", toStage: "DIAGNOSIS", toColumn: "CHECK_IN",
      idempotencyKey: randomUUID(), reason: "Synthetic denied-store mutation",
    } });
    expect([403, 404]).toContain(inaccessible.status());
    expect(await prisma.shopReconLifecycle.findUnique({ where: { repairOrderId: fixture.restricted.id } })).toBeNull();
    const missingEvidence = await mobile.request.post(`/api/recon-board/${fixture.otherOwner.id}/transition`, { data: {
      expectedVersion: 1, fromStage: "INSPECTION_CONCERN_VERIFICATION", toStage: "DIAGNOSIS", toColumn: "CHECK_IN",
      idempotencyKey: randomUUID(), reason: "Synthetic absent draft refusal",
    } });
    expect(missingEvidence.status()).toBe(409);
    expect(await prisma.shopReconLifecycle.findUnique({ where: { repairOrderId: fixture.otherOwner.id } })).toBeNull();
    expect(await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } })).toEqual(initial);
    expect(await prisma.shopReconLifecycleEvent.count({ where: { lifecycleId: fixture.lifecycle.id, eventType: "STAGE_COMPLETED" } })).toBe(0);
    // Canonical action contract/body is captured directly from the UI request.
    await mobile.setViewportSize({ width: 390, height: 844 });
    await active.scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: testInfo.outputPath("m2-mobile-my-work.png") });
    await expandReconCard(active);
    const advance = active.getByRole("button", { name: "Advance current step", exact: true });
    await advance.focus();
    await advance.press("Enter");
    await expect(mobile.getByRole("form", { name: "Confirm repair stage transition" })).toBeVisible();
    await mobile.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } })).toEqual(initial);
    const expectTint = async (percent: number) => {
      await expect.poll(() => active.evaluate((element, mix) => {
        const cardStyle = getComputedStyle(element);
        const sample = document.createElement("span");
        sample.style.backgroundColor = `color-mix(in srgb, var(--card-accent) ${mix}%, var(--surface-strong))`;
        element.append(sample);
        const expected = getComputedStyle(sample).backgroundColor;
        sample.remove();
        const actual = cardStyle.backgroundColor;
        if (actual !== expected) {
          const rules: string[] = [];
          const walk = (list: CSSRuleList) => { for (const rule of list) {
            if (rule instanceof CSSStyleRule && element.matches(rule.selectorText) && (rule.style.background || rule.style.backgroundColor)) rules.push(rule.cssText.slice(0, 1200));
            if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
          } };
          for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch {} }
          return { actual, expected, surface: element.hasAttribute("data-recon-card-surface"), tint: cardStyle.getPropertyValue("--card-tint-amount"), rules };
        }
        return expected !== "rgba(0, 0, 0, 0)";
      }, percent)).toBe(true);
    };
    await expectTint(13);
    await mobile.screenshot({ path: testInfo.outputPath("m2-mobile-light.png") });
    await mobile.setViewportSize({ width: 1440, height: 900 });
    await mobile.getByRole("button", { name: "Use dark appearance" }).click();
    await expect(mobile.locator("html")).toHaveAttribute("data-app-theme", "dark");
    await expectTint(24);
    await mobile.setViewportSize({ width: 390, height: 844 });
    await active.scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: testInfo.outputPath("m2-mobile-dark.png") });
    await mobile.setViewportSize({ width: 1440, height: 900 });
    await active.scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: testInfo.outputPath("m2-desktop-dark.png") });
    await mobile.getByRole("button", { name: "Use light appearance" }).click();
    await expectTint(13);
    await active.scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: testInfo.outputPath("m2-desktop-light.png") });
    const destination = mobile.locator('[aria-label^="Customer Vehicles"][aria-label$="Approval"]');
    await expect(active).toHaveAttribute("draggable", "true");
    await mobile.evaluate(() => { const observer = new MutationObserver(() => { if (document.querySelector('[data-drop-target="eligible"]')) document.documentElement.dataset.reconHighlightObserved = "true"; }); observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:["data-drop-target"]}); });
    await dragCardToCell(mobile, active, destination, "eligible");
    await expect(mobile.locator("html")).toHaveAttribute("data-recon-highlight-observed","true");
    await expect(mobile.getByRole("form", { name: "Confirm repair stage transition" })).toBeVisible();
    await expandReconCard(active);
    await expect(active).toContainText("Diagnosis");
    expect(await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } })).toEqual(initial);
    await mobile.getByLabel("Transition reason").fill("Synthetic M2 verified diagnosis completion");
    await mobile.getByRole("form", { name: "Confirm repair stage transition" }).scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: testInfo.outputPath("m2-mobile-advance.png") });
    const command = mobile.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/api/") && response.url().includes("recon"));
    await mobile.getByRole("button", { name: "Confirm advance", exact: true }).click();
    const response = await command;
    expect(response.ok(), await response.text()).toBe(true);
    const body = response.request().postDataJSON();
    expect(new URL(response.url()).pathname).toBe(endpoint);
    await expandReconCard(active);
    await expect(active).toContainText("Findings & Repair Plan");
    await expect(destination.getByTestId(`recon-card-${fixture.target.id}`)).toBeVisible();
    await mobile.reload();
    await expect(destination.getByTestId(`recon-card-${fixture.target.id}`)).toBeVisible();
    await expandReconCard(active);
    await expect(active).toContainText("Findings & Repair Plan");
    await active.scrollIntoViewIfNeeded();
    await mobile.screenshot({ path: testInfo.outputPath("m2-mobile-transition-completed.png") });
    const changed = await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } });
    expect(changed.stage).toBe("FINDINGS_REPAIR_PLAN");
    expect(changed.version).toBe(initial.version + 1);
    const events = await prisma.shopReconLifecycleEvent.findMany({ where: { lifecycleId: fixture.lifecycle.id, eventType: "STAGE_COMPLETED" } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorUserId: mechanic.id, fromStage: "DIAGNOSIS", toStage: "FINDINGS_REPAIR_PLAN" });
    expect(events[0].reason).toContain("TMS Recon: Synthetic M2 verified diagnosis completion");
    // An exact replay cannot create a second canonical event.
    const replay = await mobile.request.post(endpoint, { data: body });
    expect(replay.ok(), await replay.text()).toBe(true);
    expect(await replay.json()).toMatchObject({ ok: true, duplicate: true, version: changed.version });
    expect(await prisma.shopReconLifecycleEvent.count({ where: { lifecycleId: fixture.lifecycle.id, eventType: "STAGE_COMPLETED" } })).toBe(1);
    expect(await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } })).toEqual(changed);
  } finally { await context.close(); }
});

test("M2 OFF flag prevents the new command even for a valid authorized synthetic lifecycle", async ({ page }) => {
  test.skip(mode !== "OFF", "Requires independent OFF launch.");
  assertIsolation();
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const mechanic = await prisma.user.findUniqueOrThrow({ where: { email: "casey.mechanic@local.test" } });
  const fixture = await seedScope(manager.id, mechanic.id);
  await login(page, mechanic.email);
  const initial = await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } });
  const result = await page.request.post(`/api/recon-board/${fixture.target.id}/transition`, { data: {
    expectedVersion: initial.version, fromStage: initial.stage, toStage: "FINDINGS_REPAIR_PLAN", toColumn: "APPROVAL",
    idempotencyKey: randomUUID(), reason: "Synthetic OFF mutation refusal",
  } });
  expect(result.status()).toBe(403);
  expect(await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { id: fixture.lifecycle.id } })).toEqual(initial);
  expect(await prisma.shopReconLifecycleEvent.count({ where: { lifecycleId: initial.id, eventType: "STAGE_COMPLETED" } })).toBe(0);
});

test("M2 saved filters, user isolation, return position and priority queue", async ({page})=>{
  test.skip(mode!=="LIVE","Requires independent LIVE launch.");
  assertIsolation();
  const manager=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
  const mechanic=await prisma.user.findUniqueOrThrow({where:{email:"casey.mechanic@local.test"}});
  const fixture=await seedScope(manager.id,mechanic.id,false);
  await login(page,manager.email);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  await page.setViewportSize({width:1100,height:800});
  await page.goto(boardPath({q:fixture.vehicle.stockNumber!,lane:"CUSTOMER_REPAIR",owner:manager.id}));
  const card=cardFor(page,fixture.otherOwner.id);
  await expect(card).toBeVisible();
  if(!await page.getByTestId("recon-saved-views").evaluate((el)=> (el as HTMLDetailsElement).open)) await page.getByText("Saved views",{exact:true}).click();
  await page.getByLabel("View name",{exact:true}).fill("Customer lane test");
  await page.getByRole("button",{name:"Save current filters",exact:true}).click();
  await expect(page.getByText("View saved.",{exact:true})).toBeVisible();
  await page.reload({waitUntil:"domcontentloaded"});
  await expect(page.getByTestId("recon-saved-views").locator("option").filter({hasText:"Customer lane test"})).toHaveCount(1,{timeout:30000});
  if(!await page.getByTestId("recon-saved-views").evaluate((el)=> (el as HTMLDetailsElement).open)) await page.getByText("Saved views",{exact:true}).click();
  await expect(page.getByLabel("Saved view",{exact:true})).toBeVisible({timeout:10000});
  await page.getByLabel("Saved view",{exact:true}).selectOption("Customer lane test",{timeout:10000});
  await page.getByRole("button",{name:"Apply view",exact:true}).click();
  await expect(page).toHaveURL(url=>url.searchParams.get("lane")==="CUSTOMER_REPAIR"&&url.searchParams.get("owner")===manager.id&&!url.searchParams.has("q"));
  await page.goto(boardPath({q:fixture.vehicle.stockNumber!,lane:"CUSTOMER_REPAIR",owner:manager.id}));
  await expect(card).toBeVisible();
  const fullLane=page.getByRole("button",{name:/Inventory Vehicles/});
  if(await fullLane.getAttribute("aria-expanded")==="true") await fullLane.click();
  await expect(fullLane).toHaveAttribute("aria-expanded","false");
  await fullLane.click();
  await expect(fullLane).toHaveAttribute("aria-expanded","true");
  await expandReconCard(card);
  const classic=card.getByRole("link",{name:"Open in Classic",exact:true});
  await classic.click();
  await expect(page).toHaveURL(url=>url.pathname==="/vehicles/repair-workbench"&&url.searchParams.get("repairOrderId")===fixture.otherOwner.id,{timeout:30000});
  const stored=await page.evaluate(()=>Object.entries(sessionStorage).find(([k])=>k.startsWith("tms-recon:v1:")&&k.endsWith(":position"))?.[1]);
  expect(stored).toBeTruthy();
  const position=JSON.parse(stored!);
  expect(position.collapsed.INVENTORY_RECON).toBe(false);
  await page.getByRole("link",{name:/Back to TMS Shop & Recon/}).first().click();
  await expect(card).toBeVisible({timeout:30000});
  await expect(fullLane).toHaveAttribute("aria-expanded","true");
  await expect.poll(()=>page.evaluate(()=>Object.entries(sessionStorage).some(([k])=>k.startsWith("tms-recon:v1:")&&k.endsWith(":position")))).toBe(false);
  await expect.poll(()=>page.getByTestId("recon-scroll").evaluate((el,p)=>{
    const ancestors:number[]=[];
    for(let parent=el.parentElement;parent&&parent!==document.body;parent=parent.parentElement)ancestors.push(parent.scrollTop);
    return Math.max(Math.abs(el.scrollLeft-p.x),Math.abs(window.scrollY-p.windowY),...ancestors.map((value,i)=>Math.abs(value-(p.ancestors[i]??0))));
  },position)).toBeLessThanOrEqual(3);
  await login(page,mechanic.email);
  await prepareIsolatedRepairWorkday(page,"/recon-board");
  await page.goto(boardPath({q:fixture.vehicle.stockNumber!,mine:"1"}));
  const mine=page.getByRole("region",{name:"My Work priority queue"});
  await expect(page.locator('[aria-label="My Work priority queue"]')).toBeVisible();
  await expect(cardFor(page,fixture.target.id)).toBeVisible();
  await expect(cardFor(page,fixture.otherOwner.id)).toHaveCount(0);
  await expect(cardFor(page,fixture.restricted.id)).toHaveCount(0);
  if(!await page.getByTestId("recon-saved-views").evaluate((el)=> (el as HTMLDetailsElement).open)) await page.getByText("Saved views",{exact:true}).click();
  await expect(page.getByLabel("Saved view",{exact:true}).locator("option")).toHaveCount(1);
  await expect(mine).toHaveCount(1);
});
