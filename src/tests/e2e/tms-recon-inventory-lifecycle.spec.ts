import { expandReconCard } from "./helpers/expand-recon-card";
import { createHash, randomUUID } from "node:crypto";
import { expect as playwrightExpect, test, type Page } from "@playwright/test";
import { prisma } from "@/server/db/client";
import { FINAL_REPAIR_QC_TEMPLATE, repairChecklistItems } from "@/lib/final-repair-qc";
import { INITIAL_MINNEAPOLIS_LOCATION as location } from "@/server/appointments/location-foundation";
import { getShopReconStageWorkspace } from "@/server/shop-recon/stage-workspace";
import { columnForStage } from "@/server/tms-recon/projection";
import { prepareIsolatedRepairWorkday } from "./helpers/synthetic-workday";

const expect = playwrightExpect.configure({ timeout: 30_000 });

test.skip(process.env.TMS_RECON_TEST_MODE !== "LIVE", "Requires isolated TMS Recon LIVE preview.");
test.setTimeout(420_000);

async function command(page: Page, url: string, data: Record<string, unknown>) {
  const response = await page.request.post(url, { data });
  expect(response.ok(), `${url} ${String(data.action ?? "")} ${await response.text()}`).toBe(true);
  return response.json();
}

for (const complex of [false, true]) test(`a newly checked-in inventory repair follows ${complex ? "Full" : "Rapid"} Recon through genuine shop handoff`, async ({ page }) => {
  const db = new URL(process.env.DATABASE_URL ?? "invalid:");
  const app = new URL(process.env.PLAYWRIGHT_BASE_URL ?? "invalid:");
  if (db.hostname !== "127.0.0.1" || app.hostname !== "127.0.0.1" || !db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_")) throw new Error("Requires disposable local TMS Recon test schema and server.");
  page.setDefaultTimeout(30_000);
  const tag = `INVENTORY-JOURNEY-${randomUUID().slice(0, 8)}`;
  const site = { organizationId: location.organizationId, locationId: location.id };
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const vehicle = await prisma.vehicle.create({ data: { organizationId: site.organizationId, vehicleNumber: tag, stockNumber: tag, year: 2021, make: "Kia", model: "Sorento", vinState: "NON_VIN_EXCEPTION", nonVinReason: "Isolated synthetic lifecycle", vinValidationSource: "SYNTHETIC_E2E" } });
  const unit = await prisma.inventoryUnit.create({ data: { ...site, vehicleId: vehicle.id, ownerUserId: manager.id, inventoryNumber: tag, financialAcquiredAt: new Date(), stageStartedAt: new Date(), targetAt: new Date(Date.now() + 86_400_000), nextAction: "Synthetic inventory recon" } });
  const part = await prisma.part.create({ data: { organizationId: site.organizationId, partNumber: tag, description: "Synthetic bracket", standardCostCents: 300 } });
  const bin = await prisma.partStockLocation.create({ data: { ...site, code: tag, name: "Synthetic lifecycle stock", type: "BIN" } });
  await prisma.partStockBalance.create({ data: { organizationId: site.organizationId, partId: part.id, stockLocationId: bin.id, onHandQuantity: 1, availableQuantity: 1 } });
  const login = await page.request.post("/api/auth/login", { data: { email: manager.email, password: "dispatch123!" } });
  expect(login.ok(), await login.text()).toBe(true);
  const boardPath = `/recon-board?q=${tag}`;
  await prepareIsolatedRepairWorkday(page, boardPath);
  await page.goto(boardPath);
  await page.getByText("New repair order", { exact: true }).click();
  const intake = page.getByRole("link", { name: "Inventory intake" });
  const intakeURL = new URL((await intake.getAttribute("href"))!, page.url());
  expect(intakeURL.searchParams.get("returnTo")).toContain("/recon-board");
  const concern = `Synthetic bracket concern ${tag}`;
  for (const [key, value] of Object.entries({ vehicleId: vehicle.id, concernSummary: concern })) intakeURL.searchParams.set(key, value);
  await page.goto(intakeURL.href);
  await page.getByText("Authorization, ownership, promise & advanced custody", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Inventory location" })).toHaveValue(location.name);
  await page.getByRole("combobox", { name: "Consent status" }).selectOption("NOT_REQUIRED");
  await page.getByRole("combobox", { name: "Assign technician" }).selectOption(manager.id);
  await page.locator("footer.sic-footer").getByRole("button", { name: "Complete Check-In & Create Repair Order" }).click();
  await expect(page.getByRole("heading", { name: /^RO-/ })).toBeVisible();
  const order = await prisma.repairOrder.findFirstOrThrow({ where: { vehicleId: vehicle.id }, include: { serviceVisit: true } });
  expect(order.serviceVisit.concernSummary).toBe(concern);
  expect(order).toMatchObject({ origin: "INVENTORY_RECON", inventoryUnitId: unit.id, customerId: null });
  const planning = `/api/repair-orders/${order.id}/planning`;
  const parts = `/api/repair-orders/${order.id}/parts`;
  const metadata = (step: string) => ({ idempotencyKey: `${tag}-${step}`, reason: `Synthetic lifecycle ${step}` });
  const time = () => new Date().toISOString();
  const card = page.getByTestId(`recon-card-${order.id}`);
  async function board() {
    await page.goto(boardPath);
    await expect(card).toHaveCount(1);
    await expandReconCard(card);
    await expect(card).toContainText(order.repairOrderNumber);
  }
  await board();
  await expandReconCard(card);
  await card.getByRole("link", { name: "Open in Classic", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Repair Workbench" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("repairOrderId")).toBe(order.id);
  expect(new URL(page.url()).searchParams.get("returnTo")).toContain("/recon-board");
  const inspection = { action: "RECORD_INSPECTION", templateCode: "TEST", templateVersion: 1, items: [{ key: "bracket", label: "Synthetic bracket", result: "FAIL" }], summary: "Synthetic bracket requires replacement", startedAt: time(), completedAt: time(), ...metadata("inspection") };
  expect(order.serviceVisit.consentStatus).toBe("NOT_REQUIRED");
  await command(page, planning, { ...inspection, startedAt: time(), completedAt: time() });
  await command(page, planning, { action: "RECORD_DIAGNOSIS", concern, cause: "Synthetic bracket fault", diagnosedAt: time(), uncertainty: "LOW", evidence: ["Synthetic bench check"], symptoms: [concern], tests: [{ name: "Synthetic observation", result: "Confirmed" }], proposedCorrection: "Replace bracket", recommendation: "Replace bracket", technicianUserId: manager.id, ...metadata("diagnosis") });
  await command(page, planning, { action: "PRESENT_ESTIMATE", estimateWorkflow: "WORKBENCH_ESTIMATE", lineItems: [{ key: "labor", type: "LABOR", description: "Replace synthetic bracket", quantity: 1, unitPriceCents: 10000, laborGuideMinutes: 30, workTypeCode: complex ? "BODY" : "GENERAL_REPAIR", plannedCorrection: "Replace bracket" }, { key: "part", type: "PART", description: "Synthetic bracket", partNumber: tag, laborLineKey: "labor", quantity: 1, unitPriceCents: 2000, taxable: false }], presentedAt: time(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), presentationChannel: "INTERNAL", taxBoundary: "Synthetic fixture", ...metadata("estimate") });
  const estimate = await prisma.repairEstimateVersion.findFirstOrThrow({ where: { repairOrderId: order.id } });
  await board();
  await expandReconCard(card);
  await expect(card).toContainText("Approval pending");
  const premature = await page.request.post(planning, { data: { action: "CREATE_APPROVED_JOBS", estimateId: estimate.id, ...metadata("before-approval") } });
  expect(premature.ok()).toBe(false);
  expect(await prisma.repairJob.count({ where: { repairOrderId: order.id } })).toBe(0);
  await command(page, planning, { action: "DECIDE_AUTHORIZATION", authorizedLineKeys: ["labor", "part"], channel: "INTERNAL", decidedAt: time(), decisionActorName: manager.name, decisionActorType: "INTERNAL", disposition: "ACCEPTED", estimateVersionId: estimate.id, ...metadata("approval") });
  async function assess(suffix: string) {
    const track = await prisma.tmsReconTrack.findUnique({ where: { repairOrderId: order.id } });
    await command(page, `/api/recon-board/${order.id}/assessment`, { expectedVersion: track?.version ?? 0, complexity: complex ? "COMPLEX" : "STRAIGHTFORWARD", expectedCompletionBusinessMinutes: complex ? 1200 : 120, expectedPartsWaitBusinessDays: 0, subletStatus: "NOT_REQUIRED", risk: { structural: false, airbagRestraint: false, flood: false, highVoltage: false }, ...metadata(suffix) });
    expect((await prisma.tmsReconTrack.findUniqueOrThrow({ where: { repairOrderId: order.id } })).track).toBe(complex ? "FULL" : "RAPID");
  }
  const authorization = await prisma.repairAuthorization.findFirstOrThrow({ where: { repairOrderId: order.id } });
  await command(page, parts, { partId: part.id, quantityRequired: 1, requiredAt: time(), repairJobReference: "labor", ...metadata("demand") });
  const demand = await prisma.repairPartDemand.findFirstOrThrow({ where: { repairOrderId: order.id, partId: part.id } });
  await command(page, planning, { action: "CREATE_APPROVED_JOBS", estimateId: estimate.id, authorizationId: authorization.id, ...metadata("jobs") });
  const job = await prisma.repairJob.findFirstOrThrow({ where: { repairOrderId: order.id, authorizationId: authorization.id } });
  expect((await prisma.repairPartDemand.findUniqueOrThrow({ where: { id: demand.id } })).repairJobId).toBe(job.id);
  await board();
  await expandReconCard(card);
  await expect(card.getByText("Parts wait", { exact: true }).first()).toBeVisible();
  const reserve = { demandId: demand.id, quantity: 1, stockLocationId: bin.id, ...metadata("reserve") };
  await command(page, `${parts}/reservations`, reserve);
  await command(page, `${parts}/reservations`, reserve);
  expect((await prisma.repairPartDemand.findUniqueOrThrow({ where: { id: demand.id } })).quantityReserved).toBe(1);
  await board();
  await expandReconCard(card);
  await expect(card.locator("span").filter({ hasText: /^Parts wait$/ })).toHaveCount(0);
  await assess("track");
  await board();
  const technician = await prisma.user.create({ data: { email: `${tag.toLowerCase()}@example.invalid`, name: `Synthetic technician ${tag}`, passwordHash: "not-a-login-fixture" } });
  const resourceType = await prisma.schedulableResourceType.create({ data: { organizationId: site.organizationId, code: tag, name: "Synthetic staff resource type", kind: "STAFF", defaultCapacityMode: "EXCLUSIVE", defaultConflictPolicy: "HARD_BLOCK" } });
  await prisma.schedulableResource.create({ data: { ...site, resourceTypeId: resourceType.id, code: tag, name: technician.name, capacityMode: "EXCLUSIVE", conflictPolicy: "HARD_BLOCK", userId: technician.id, effectiveFrom: new Date(Date.now() - 86_400_000) } });
  await command(page, `/api/repair-jobs/${job.id}/dispatch`, { position: "CURRENT", scheduledStartAt: time(), scheduledEndAt: new Date(Date.now() + 3_600_000).toISOString(), technicianUserId: technician.id, resourceIds: [], ...metadata("dispatch") });
  expect((await prisma.repairJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("DISPATCHED");
  await board();
  await expandReconCard(card);
  await expect(card.locator("span").filter({ hasText: /^Parts wait$/ })).toHaveCount(0);
  const reservation = await prisma.partReservation.findFirstOrThrow({ where: { demandId: demand.id, status: "ACTIVE" } });
  await command(page, `/api/repair-jobs/${job.id}/labor`, { eventType: "START", occurredAt: time(), technicianUserId: technician.id, ...metadata("start") });
  const custody = { action: "RECORD_PART_CUSTODY", partId: part.id, quantity: 1, repairJobId: job.id, stockLocationId: bin.id, unitCostCents: 300 };
  await command(page, "/api/service-close-parts", { ...custody, type: "ISSUE", reservationId: reservation.id, occurredAt: time(), sourceId: `${tag}-issue`, ...metadata("issue") });
  await command(page, "/api/service-close-parts", { ...custody, type: "INSTALL", occurredAt: time(), sourceId: `${tag}-install`, evidence: ["Synthetic installation"], ...metadata("install") });
  await command(page, `/api/repair-jobs/${job.id}/labor`, { eventType: "FINISH", occurredAt: time(), technicianUserId: technician.id, evidence: ["Synthetic installation"], qcHandoffNotes: "Synthetic bracket installed", ...metadata("finish") });
  expect((await prisma.repairJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("READY_FOR_QC");
  await board();
  await expandReconCard(card);
  await card.getByText("Details", { exact: true }).click();
  await expandReconCard(card);
  await expect(card.getByText("QC Pending", { exact: false }).first()).toBeVisible();
  const shop = `/api/shop-recon/${order.id}`;
  const priorLifecycle = await prisma.shopReconLifecycle.findUnique({ where: { repairOrderId: order.id } });
  if (!priorLifecycle) await command(page, `${shop}/draft`, { stage: "QUALITY_CONTROL_ROAD_TEST", expectedVersion: 0, checklist: {}, formData: {}, evidence: [], ...metadata("initialize-qc") });
  else expect(priorLifecycle.stage).toBe("QUALITY_CONTROL_ROAD_TEST");
  const qcChecks = repairChecklistItems(null).map(check => ({ ...check, result: "PASS", evidence: ["Synthetic verified completion"] }));
  if (complex) {
    const failedChecks = qcChecks.map(check => check.code === "FIT_FINISH" ? { ...check, result: "FAIL", evidence: ["Synthetic unacceptable fit"], notes: "Bracket needs adjustment" } : check);
    await command(page, `/api/repair-jobs/${job.id}/quality-inspection`, { templateCode: FINAL_REPAIR_QC_TEMPLATE, templateVersion: 1, checks: failedChecks, completionEvidence: ["Synthetic original installation"], inspectedAt: time(), peerVerificationPassed: false, roadTestRequired: false, roadTestOutcome: "NOT_REQUIRED", roadTestEvidence: [], reworkInstructions: "Re-adjust bracket fit and submit fresh independent QC", ...metadata("qc-fail") });
    expect(await prisma.repairJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "READY_FOR_REPAIR" });
    expect(await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { repairOrderId: order.id } })).toMatchObject({ stage: "REPAIR_EXECUTION", operatingState: "REWORK" });
    const failedRelease = await page.request.post(`/api/repair-orders/${order.id}/release-authorization`, { data: { authorizedAt: time(), keysVerified: true, openExceptions: [], releaseEvidence: ["Synthetic premature attempt"], ...metadata("release-rework-denied") } });
    expect(failedRelease.ok()).toBe(false);
    await command(page, `/api/repair-jobs/${job.id}/dispatch`, { position: "CURRENT", scheduledStartAt: time(), scheduledEndAt: new Date(Date.now() + 3_600_000).toISOString(), technicianUserId: technician.id, resourceIds: [], ...metadata("rework-dispatch") });
    await command(page, `/api/repair-jobs/${job.id}/labor`, { eventType: "START", occurredAt: time(), technicianUserId: technician.id, ...metadata("rework-start") });
    await command(page, `/api/repair-jobs/${job.id}/labor`, { eventType: "FINISH", occurredAt: time(), technicianUserId: technician.id, evidence: ["Synthetic bracket re-adjusted, original part retained"], qcHandoffNotes: "Synthetic bracket fit corrected", ...metadata("rework-finish") });
    expect((await prisma.repairJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("READY_FOR_QC");
  }
  await command(page, `/api/repair-jobs/${job.id}/quality-inspection`, { templateCode: FINAL_REPAIR_QC_TEMPLATE, templateVersion: 1, checks: qcChecks, completionEvidence: ["Synthetic verified completion"], inspectedAt: time(), peerVerificationPassed: false, roadTestRequired: false, roadTestOutcome: "NOT_REQUIRED", roadTestEvidence: [], ...metadata("qc") });
  expect((await prisma.repairJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("QC_PASSED");
  await board();
  await expandReconCard(card);
  await expect(card.getByText("Exit confirmed", { exact: true })).toHaveCount(0);
  await command(page, `/api/repair-orders/${order.id}/release-authorization`, { authorizedAt: time(), keysVerified: true, openExceptions: [], releaseEvidence: ["Synthetic QC and keys verified"], ...metadata("release") });

  const closeParts = "/api/service-close-parts";
  await command(page, closeParts, { action: "GENERATE_INVOICE_PACKAGE", subjectId: order.id, generatedAt: time(), ...metadata("invoice-package") });
  const invoicePackage = await prisma.serviceInvoicePackage.findFirstOrThrow({ where: { repairOrderId: order.id } });
  expect(invoicePackage.mismatchCodes).toEqual([]);
  expect(invoicePackage.sourceSnapshot).toMatchObject({ billingMode: "INTERNAL_COST" });
  expect(await prisma.serviceInvoice.count({ where: { repairOrderId: order.id } })).toBe(0);
  await command(page, `/api/repair-orders/${order.id}/delivery-readiness`, { checks: [{ code: "KEYS", label: "Keys verified", passed: true, evidence: ["Synthetic keys verified"] }], evaluatedAt: time(), ...metadata("delivery") });

  const milestone = `/api/recon-board/${order.id}/milestones`;
  if (!complex) await command(page, milestone, { kind: "COSMETIC", action: "RECONCILE", expectedVersion: 0, requiredScope: false, ...metadata("cosmetic-not-required") });
  for (const kind of complex ? ["COSMETIC", "DETAIL"] : ["DETAIL"]) {
    await command(page, milestone, { kind, action: "RECONCILE", expectedVersion: 0, ...metadata(`${kind}-scope`) });
    await command(page, milestone, { kind, action: "START", expectedVersion: 1, ...metadata(`${kind}-start`) });
    const missing = await page.request.post(milestone, { data: { kind, action: "COMPLETE", expectedVersion: 2, ...metadata(`${kind}-missing`) } });
    expect(missing.status()).toBe(409);
    // This disposable fixture tests the actual evidence-link gate, not an upload provider.
    const content = Buffer.from(`Synthetic ${kind} completion observation`);
    const object = await prisma.vehicleEvidenceObject.create({ data: { organizationId: site.organizationId, uploadedByUserId: manager.id, fileName: `${tag}-${kind}.txt`, contentType: "text/plain", byteSize: content.length, checksumSha256: createHash("sha256").update(content).digest("hex"), storageKey: `synthetic/${tag}/${kind}.txt`, content, malwareStatus: "CLEAN", malwareScanner: "SYNTHETIC_E2E", malwareScannedAt: new Date(), retentionUntil: new Date(Date.now() + 86_400_000) } });
    const link = await prisma.vehicleEvidenceLink.create({ data: { organizationId: site.organizationId, evidenceObjectId: object.id, vehicleId: vehicle.id, category: "INSPECTION", subjectType: "REPAIR_ORDER", subjectId: order.id, relationship: "SYNTHETIC_COMPLETION", createdByUserId: manager.id } });
    await command(page, milestone, { kind, action: "COMPLETE", expectedVersion: 2, evidenceLinkIds: [link.id], ...metadata(`${kind}-complete`) });
    expect(await prisma.tmsReconMilestone.findFirstOrThrow({ where: { repairOrderId: order.id, kind: kind as "DETAIL" | "COSMETIC" } })).toMatchObject({ status: "DONE" });
  }

  type Stage = "QUALITY_CONTROL_ROAD_TEST" | "RELEASE_HANDOVER_READINESS" | "VEHICLE_HANDOVER_SHOP_EXIT";
  async function stage(current: Stage, next: Stage, fields: Record<string, string | number>, refs: string[]) {
    const lifecycle = () => prisma.shopReconLifecycle.findUniqueOrThrow({ where: { repairOrderId: order.id } });
    const definition = getShopReconStageWorkspace(current);
    const formData = { ...Object.fromEntries(definition.fields.filter(f => f.type === "checkbox").map(f => [f.key, true])), ...fields };
    const checklist = Object.fromEntries(definition.checklist.map((_, i) => [`item_${i + 1}`, true]));
    expect((await lifecycle()).stage).toBe(current);
    await command(page, `${shop}/draft`, { stage: current, expectedVersion: (await lifecycle()).version, checklist, formData, evidence: refs, ...metadata(`${current}-draft`) });
    await command(page, `${shop}/evidence`, { expectedVersion: (await lifecycle()).version, ...metadata(`${current}-publish`) });
    await command(page, `/api/recon-board/${order.id}/transition`, { expectedVersion: (await lifecycle()).version, fromStage: current, toStage: next, toColumn: columnForStage(next), returnTo: boardPath, milestoneAcknowledgements: [], ...metadata(`${current}-transition`) });
  }
  const qc = await prisma.repairQualityInspection.findFirstOrThrow({ where: { repairJobId: job.id }, orderBy: { version: "desc" } });
  expect(qc).toMatchObject({ disposition: "PASSED", version: complex ? 2 : 1 });
  await stage("QUALITY_CONTROL_ROAD_TEST", "RELEASE_HANDOVER_READINESS", { qcDisposition: "Pass", roadTest: "Not required", qcNotes: "Synthetic independent QC passed" }, [qc.id, "Synthetic independent inspection recorded road test not required"]);
  await stage("RELEASE_HANDOVER_READINESS", "VEHICLE_HANDOVER_SHOP_EXIT", { releaseDestination: "Inventory lifecycle", finalCost: invoicePackage.installedPartsCostCents / 100, keyCountReady: order.serviceVisit.keysReceivedCount ?? 0, readinessNotes: "Synthetic receiving staff and keys verified" }, [invoicePackage.id, "Synthetic governed release readiness and key count reconciled"]);
  await board();
  await expandReconCard(card);
  await expect(card.getByText("Exit confirmed", { exact: true })).toHaveCount(0);
  await stage("VEHICLE_HANDOVER_SHOP_EXIT", "VEHICLE_HANDOVER_SHOP_EXIT", { handoffDestination: "Inventory lifecycle", keyCountReleased: order.serviceVisit.keysReceivedCount ?? 0, receiverAcceptance: "Synthetic inventory receiving staff", finalLocation: "Synthetic inventory receiving area" }, [invoicePackage.id, qc.id]);
  expect(await prisma.shopReconLifecycle.findUniqueOrThrow({ where: { repairOrderId: order.id } })).toMatchObject({ stage: "VEHICLE_HANDOVER_SHOP_EXIT", operatingState: "CLOSED" });
  expect(await prisma.vehicleCustodyEvent.count({ where: { vehicleId: vehicle.id, sourceCode: "SHOP_RECON_STAGE_16", sourceReference: order.id, eventType: "CHECK_OUT", custodianType: "INVENTORY_OPERATIONS" } })).toBe(1);
  await page.goto(`${boardPath}&recent=1`);
  await expect(card).toHaveCount(1);
  await expandReconCard(card);
  await expect(card.getByText("Exit confirmed", { exact: true })).toBeVisible();
  await expandReconCard(card);
  await expect(card).toContainText("Shop handoff completed");
  // Shop exit cannot silently imply frontline readiness.
  expect((await prisma.inventoryUnit.findUniqueOrThrow({ where: { id: unit.id } })).lifecycleStage).not.toBe("FRONTLINE_READY");
  expect(await prisma.repairOrder.count({ where: { vehicleId: vehicle.id } })).toBe(1);

  if (!complex) {
    // Exercise the existing Inventory-to-Frontline workflow with the actual
    // repair order, cost and handoff. Existing inventory uses the governed legacy
    // acquisition-provenance bridge, not a fabricated new acquisition history.
    const workflowStart = await command(page, "/api/frontline-workflows", { inventoryUnitId: unit.id, ownerUserId: technician.id, policyVersion: "INV-ITF/1.0.0", targetAt: new Date(Date.now() + 86_400_000).toISOString(), ...metadata("frontline-start") });
    const workflowId = workflowStart.result.id as string;
    const endpoint = `/api/frontline-workflows/${workflowId}/commands`;
    const workflow = () => prisma.inventoryFrontlineWorkflow.findUniqueOrThrow({ where: { id: workflowId } });
    const step = async (action: string, payload: Record<string, unknown>, expectedStage: string, suffix = action) => {
      await command(page, endpoint, { action, expectedVersion: (await workflow()).version, ...payload, ...metadata(`frontline-${suffix}`) });
      expect((await workflow()).stage).toBe(expectedStage);
    };
    const deny = async (action: string, payload: Record<string, unknown>, suffix: string) => {
      const before = await workflow();
      const reply = await page.request.post(endpoint, { data: { action, expectedVersion: before.version, ...payload, ...metadata(`frontline-denied-${suffix}`) } });
      expect(reply.ok(), await reply.text()).toBe(false);
      expect((await workflow()).version).toBe(before.version);
      expect((await prisma.inventoryUnit.findUniqueOrThrow({ where: { id: unit.id } })).lifecycleStage).not.toBe("FRONTLINE_READY");
    };
    async function evidence(name: string, category: "PHOTO" | "INSPECTION" | "TITLE", content: Buffer, contentType = "text/plain") {
      const fileName = `${tag}-${name}.${category === "PHOTO" ? "png" : "txt"}`;
      const object = await prisma.vehicleEvidenceObject.create({ data: { organizationId: site.organizationId, uploadedByUserId: manager.id, fileName, contentType, byteSize: content.length, checksumSha256: createHash("sha256").update(content).digest("hex"), storageKey: `synthetic/${tag}/${fileName}`, content, malwareStatus: "CLEAN", malwareScanner: "SYNTHETIC_E2E", malwareScannedAt: new Date(), retentionUntil: new Date(Date.now() + 86_400_000) } });
      await prisma.vehicleEvidenceLink.create({ data: { organizationId: site.organizationId, evidenceObjectId: object.id, vehicleId: vehicle.id, category, subjectType: "INVENTORY_UNIT", subjectId: unit.id, relationship: "SYNTHETIC_FRONTLINE_EVIDENCE", createdByUserId: manager.id } });
      return object.id;
    }
    const receiptEvidence = await evidence("receipt", "INSPECTION", Buffer.from(`Synthetic accepted intake ${order.serviceVisitId}`));
    const inspectionEvidence = await evidence("inspection", "INSPECTION", Buffer.from(`Synthetic verified concern, ${order.id}`));
    const qualityEvidence = await evidence("quality", "INSPECTION", Buffer.from(`Synthetic independent QC inspection ${qc.id}`));
    const titleEvidence = await evidence("title", "TITLE", Buffer.from("Synthetic title/document acceptance for a disposable inventory fixture"));
    // Five distinct linked media records represent synthetic photo fixtures. Their
    // contents are a tiny valid PNG, not actual imagery of a customer's vehicle.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jU+kAAAAASUVORK5CYII=", "base64");
    const photoReferences: string[] = [];
    for (const view of ["front", "rear", "left", "right", "interior"]) photoReferences.push(await evidence(view, "PHOTO", png, "image/png"));
    expect(await prisma.inventoryAcquisitionCase.count({ where: { inventoryUnitId: unit.id } })).toBe(1);
    await deny("AUTHORIZE_RELEASE", {}, "before-gates");
    await step("PLAN_TRANSPORT", { transportRequired: false, method: "Existing vehicle already at dealership", expectedAt: new Date(Date.now() + 3_600_000).toISOString(), estimatedCostCents: 0 }, "RECEIPT_AND_CUSTODY");
    await step("RECORD_RECEIPT", { arrivedAt: order.serviceVisit.arrivedAt!.toISOString(), conditionSummary: concern, custodyAccepted: true, identityMatch: true, keyCount: order.serviceVisit.keysReceivedCount, mileage: 100000, evidenceObjectIds: [receiptEvidence] }, "INSPECTION_AND_TRIAGE");
    await step("RECORD_INSPECTION", { templateCode: "INV-INSPECTION", templateVersion: 1, templateComplete: true, checklistResults: [{ code: "BRACKET", label: "Synthetic bracket inspected", status: "CONCERN" }], evidenceObjectIds: [inspectionEvidence], findings: [concern], identityConflict: false, safetyCriticalFail: false, titleConcern: false, diagnosticRequired: false }, "RECON_PLAN_AND_APPROVAL");
    await step("APPROVE_RECON_PLAN", { approved: true, approvedAmountCents: authorization.authorizedAmountCents, repairOrderId: order.id, planVersion: estimate.version, evidenceObjectIds: [inspectionEvidence] }, "PARTS_AND_REPAIR_EXECUTION");
    await step("VERIFY_EXECUTION", {}, "QUALITY_AND_SAFETY_VERIFICATION");
    expect((await workflow()).executionSnapshot).toMatchObject({ repairOrderId: order.id, jobCount: 1, partDemandCount: 1 });
    await deny("VERIFY_QUALITY", { safetyPass: false, legalPass: true, qcPass: true, roadTestApplicable: false, evidenceObjectIds: [qualityEvidence] }, "failed-safety");
    await step("VERIFY_QUALITY", { safetyPass: true, legalPass: true, qcPass: true, roadTestApplicable: false, evidenceObjectIds: [qualityEvidence] }, "TITLE_DOCUMENT_READINESS");
    await deny("RECORD_TITLE_READY", { allRequirementsAccepted: true, externalDependencyClear: false, evidenceObjectIds: [titleEvidence], requirementPolicyVersion: "TITLE/1.0.0" }, "title-dependency");
    await step("RECORD_TITLE_READY", { allRequirementsAccepted: true, externalDependencyClear: true, evidenceObjectIds: [titleEvidence], requirementPolicyVersion: "TITLE/1.0.0" }, "MERCHANDISING_AND_PRICING");
    const merchandise = { factsVerified: true, mediaApproved: true, contentApproved: true, priceApproved: true, description: `Synthetic ${vehicle.year} ${vehicle.make} ${vehicle.model}`, priceCents: 450000, priceApprovedByUserId: manager.id, listingChannels: ["INTERNAL_MANUAL"], channelReconciled: false };
    await deny("VERIFY_MERCHANDISING", { ...merchandise, photoReferences: photoReferences.slice(0, 4) }, "four-photos");
    await step("VERIFY_MERCHANDISING", { ...merchandise, photoReferences }, "MERCHANDISING_AND_PRICING", "publication-pending");
    await deny("AUTHORIZE_RELEASE", {}, "publication-unreconciled");
    await step("VERIFY_MERCHANDISING", { ...merchandise, photoReferences, channelReconciled: true }, "FRONTLINE_RELEASE_REVIEW", "publication-reconciled");
    expect((await prisma.inventoryUnit.findUniqueOrThrow({ where: { id: unit.id } })).lifecycleStage).toBe("PHOTOGRAPHY_MERCHANDISING");
    await step("AUTHORIZE_RELEASE", {}, "FRONTLINE_READY");
    expect(await prisma.inventoryUnit.findUniqueOrThrow({ where: { id: unit.id } })).toMatchObject({ lifecycleStage: "FRONTLINE_READY" });
    expect(await prisma.inventoryMerchandisingPackage.findUniqueOrThrow({ where: { inventoryUnitId: unit.id } })).toMatchObject({ frontlineReady: true });
    expect(await prisma.inventoryUnitStateEvent.count({ where: { inventoryUnitId: unit.id, toStage: "FRONTLINE_READY", actorUserId: manager.id } })).toBe(1);
    await step("POST_RELEASE_VERIFY", { physicalAvailable: true, internalAvailable: true, digitalAvailable: true }, "POST_RELEASE_VERIFICATION");
    expect(await workflow()).toMatchObject({ operatingState: "COMPLETED", ownerUserId: technician.id });
    expect(await prisma.repairOrder.count({ where: { vehicleId: vehicle.id } })).toBe(1);
    await page.goto(`${boardPath}&recent=1`);
    await expandReconCard(card);
    await expect(card.getByText("Exit confirmed", { exact: true })).toBeVisible();
    expect(await prisma.vehicleCustodyEvent.count({ where: { vehicleId: vehicle.id, sourceCode: "SHOP_RECON_STAGE_16", sourceReference: order.id } })).toBe(1);
  }
});
