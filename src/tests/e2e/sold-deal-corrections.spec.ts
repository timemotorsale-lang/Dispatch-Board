import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db/client";
import { SHARED_DEVELOPMENT_PASSWORD } from "@/server/auth/dev-seed-data";

test("reopen finalized paperwork, revise the assigned deal and record it sold again", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  if (!schema?.startsWith("dispatch_board_e2e_")) throw new Error("An isolated preview database is required.");
  const manager = await browser.newPage({ baseURL });
  const staff = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  for (const [page, email] of [[manager, "morgan.manager@local.test"], [staff, "jordan.sales@local.test"]] as const) {
    await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
    expect((await page.request.post("/api/auth/login", { data: { email, password: SHARED_DEVELOPMENT_PASSWORD } })).ok()).toBeTruthy();
  }
  const id = randomUUID();
  const name = "Sample Sold Deal Correction " + id.slice(0, 8);
  const api = "/api/crm/v1/deal-drafts";
  const paperwork = `/sales-documents?draftId=${id}`;
  const originalDate = "2026-10-15T18:00:00.000Z";
  const owner = await prisma.user.findUniqueOrThrow({ where: { email: "jordan.sales@local.test" } });
  const organizationId = "org-time-motor-sales";
  const vin = "1HGCM82633A" + String(parseInt(id.slice(0, 8), 16) % 1000000).padStart(6, "0");
  const customer = await prisma.customer.create({ data: { organizationId, customerNumber: "CORRECT-" + id, ownerUserId: owner.id, displayName: name } });
  const vehicle = await prisma.vehicle.create({ data: { organizationId, vehicleNumber: "CORRECT-" + id, vin, year: 2003, make: "Honda", model: "Accord" } });
  const headers = { Origin: baseURL! };
  const created = await staff.request.post(api, { headers, data: {
    id, revision: 0,
    pathway: "bhph", customerId: customer.id, customerName: name, vehicleReference: vin,
    snapshot: { "desk:workflowId": "bhph", "desk:identity": { customerId: customer.id, vehicleId: vehicle.id }, "desk:form": { customerId: customer.id, vehicle: vin, amount: "12500" }, "bhph:vehicleFacts": { vin }, "bhph:terms": { downPayment: "$1000" } },
  } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const draft = await created.json();
  const sold = await staff.request.patch(api, { headers, data: { id, action: "MARK_SOLD", revision: draft.revision, confirmed: true } });
  expect(sold.ok(), await sold.text()).toBeTruthy();
  await prisma.dealDeskDraft.update({ where: { id }, data: { statusHistory: [{ from: "IN_PROGRESS", to: "SOLD", action: "MARK_SOLD", at: originalDate }] } });
  const finalized = await staff.request.patch(api, { headers, data: { id, action: "FINISH", revision: (await sold.json()).revision } });
  expect(finalized.ok(), await finalized.text()).toBeTruthy();
  const { jacketId, revision } = await finalized.json();
  const originalPacket = await prisma.salesDocumentJacket.findUniqueOrThrow({ where: { id: jacketId }, include: { versions: true } });
  expect(originalPacket.versions).toHaveLength(1);
  const managerAccount = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const deliveryVerification = await prisma.documentLibraryAuditEvent.create({ data: {
    organizationId: originalPacket.organizationId, packetId: originalPacket.packetId, subjectType: "DEAL", subjectId: id,
    actorUserId: managerAccount.id, action: "DEAL_MILESTONE_RECORDED",
    note: "Synthetic verified delivery", metadata: { dimension: "DELIVERY", state: "VERIFIED" },
    occurredAt: new Date("2026-10-17T18:00:00.000Z"), idempotencyKey: randomUUID(),
  } });

  await staff.goto(paperwork);
  await staff.getByLabel("Change deal status · Sold", { exact: true }).click();
  await expect(staff.getByRole("button", { name: "Move to Pending", exact: true })).toBeVisible();
  await expect(staff.getByRole("button", { name: "Request unwind review", exact: true })).toHaveCount(0);
  const toggle = (restricted: boolean) => manager.request.patch("/api/settings/team/workflow-access", {
    headers, data: { userId: owner.id, dealsRestricted: owner.dealsRestricted, calendarRestricted: owner.calendarRestricted, dealStatusRestricted: restricted, reason: "Synthetic permission check" }
  });
  try {
    await manager.goto("/settings/team");
    const access = manager.getByRole("region", { name: "Deals and Calendar access" });
    await access.getByLabel("Staff member", { exact: true }).selectOption(owner.id, { timeout: 15000 });
    await expect(access.getByRole("checkbox", { name: "Change deal status" })).toBeChecked();
    await access.getByRole("checkbox", { name: "Change deal status" }).uncheck();
    await access.getByLabel("Reason", { exact: true }).fill("Verify temporary restriction.");
    await access.getByRole("button", { name: "Save access" }).click();
    await expect(access.getByRole("status")).toHaveText("Staff workflow access updated.");
    expect((await staff.request.patch(api, { headers, data: { id, jacketId, revision, jacketRevision: originalPacket.revision, action: "MOVE_PENDING", confirmed: true, note: "Test denial" } })).status()).toBe(403);
    expect((await staff.request.patch(api, { headers, data: { id, jacketId, revision, action: "CORRECT_DEAL_DATE", field: "SOLD", previousDate: "2026-10-15", businessDate: "2026-10-14", confirmed: true, note: "Test denial" } })).status()).toBe(403);
    await staff.reload();
    await staff.getByLabel("Change deal status · Sold", { exact: true }).click();
    await expect(staff.getByText("A General Manager has turned off your deal status and date changes.")).toBeVisible();
  } finally {
    expect((await toggle(owner.dealStatusRestricted)).ok()).toBe(true);
  }
  for (const [label, newDate] of [["sold date", "2026-10-14"], ["delivery date", "2026-10-16"]] as const) {
    await staff.reload();
    await staff.getByLabel("Change deal status · Sold", { exact: true }).click();
    await staff.getByRole("button", { name: `Correct ${label}`, exact: true }).click();
    const dates = staff.getByRole("dialog", { name: `Correct ${label}` });
    await dates.getByLabel(`Corrected ${label}`, { exact: true }).fill(newDate);
    await dates.getByLabel("Reason").fill("Correct the recorded date using the original agreement.");
    const saveDate = dates.getByRole("button", { name: "Save corrected date" });
    await expect(saveDate).toBeDisabled();
    await dates.getByRole("checkbox").check();
    await saveDate.click();
    await expect(dates).toHaveCount(0, { timeout: 30000 });
    await expect(staff.getByText(newDate, { exact: false })).toBeVisible();
  }
  expect(await prisma.documentLibraryAuditEvent.findUnique({ where: { id: deliveryVerification.id } })).toEqual(deliveryVerification);

  await manager.goto(paperwork);
  const status = manager.getByLabel("Change deal status · Sold", { exact: true });
  await status.click();
  await manager.getByRole("button", { name: "Request unwind review", exact: true }).click();
  const unwind = manager.getByRole("dialog", { name: "Request unwind review" });
  await unwind.getByLabel("Reason").fill("Check unwind review wording without changing the sale");
  await expect(unwind.getByRole("button", { name: "Request unwind review", exact: true })).toBeDisabled();
  await unwind.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(status).toBeVisible();
  await staff.reload();
  await staff.getByLabel("Change deal status · Sold", { exact: true }).click();
  await staff.getByRole("button", { name: "Move to Pending", exact: true }).click();
  const confirm = staff.getByRole("dialog", { name: "Move to Pending" });
  await confirm.getByLabel("Reason").fill("Correct the recorded down payment.");
  const submit = confirm.getByRole("button", { name: "Move to Pending", exact: true });
  await expect(submit).toBeDisabled();
  await confirm.getByRole("checkbox").check();
  await submit.click();
  await expect(staff.getByRole("heading", { name: "Pending corrections" })).toBeVisible({ timeout: 30000 });
  await manager.reload();
  await expect(manager.getByRole("heading", { name: "Pending corrections" })).toBeVisible({ timeout: 30000 });
  await expect(manager.getByText(`Deal #${draft.dealNumber} ·`, { exact: false })).toBeVisible();
  expect(await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "PENDING", dealNumber: draft.dealNumber });
  expect((await prisma.salesDocumentPacketVersion.findMany({ where: { jacketId } }))).toEqual(originalPacket.versions);
  const reopened = await prisma.salesDocumentJacket.findUniqueOrThrow({ where: { id: jacketId } });
  expect((await manager.request.patch(`/api/sales-documents/${jacketId}`, { headers, data: { action: "FINALIZE", revision: reopened.revision } })).status()).toBe(409);

  await staff.reload();
  await staff.getByRole("link", { name: "Edit this deal" }).click();
  await expect(staff).toHaveURL(new RegExp("draftId=" + id));
  const toolbar = staff.getByRole("region", { name: "Saved deal drafts" });
  await expect(toolbar.getByText(`Pending corrections on Deal #${draft.dealNumber}`, { exact: false })).toBeVisible({ timeout: 30000 });
  await staff.getByRole("tab", { name: "Terms & Payments", exact: true }).click();
  const downPayment = staff.getByLabel("Down payment", { exact: true });
  await downPayment.fill("$1500");
  await toolbar.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(toolbar.getByRole("status")).toContainText("Draft saved");
  await staff.reload();
  await staff.getByRole("tab", { name: "Terms & Payments", exact: true }).click();
  await expect(downPayment).toHaveValue("$1500");
  await toolbar.getByRole("button", { name: "Mark sold", exact: true }).click();
  const mark = staff.getByRole("dialog", { name: "Mark deal sold" });
  await mark.getByRole("checkbox").check();
  await mark.getByRole("button", { name: "Mark deal sold", exact: true }).click();
  await expect.poll(async () => (await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id } })).status).toBe("SOLD");
  await staff.goto(paperwork);
  const finalize = staff.getByRole("region", { name: "Finalize sold paperwork" });
  await finalize.getByRole("button", { name: "Finalize paperwork", exact: true }).click();
  await finalize.getByRole("button", { name: "Finalize with follow-ups open", exact: true }).click();
  await expect(staff.getByRole("heading", { name: "Sold · packet finalized" })).toBeVisible();
  await expect(staff.getByRole("button", { name: "Final Packets (2)" })).toBeVisible();
  const saved = await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id } });
  expect(saved).toMatchObject({ dealNumber: draft.dealNumber, status: "SOLD",
    statusHistory: expect.arrayContaining([expect.objectContaining({ action: "MARK_SOLD", from: "PENDING", effectiveAt: originalDate })]) });
  expect(await prisma.salesDocumentPacketVersion.findUnique({ where: { id: originalPacket.versions[0].id } })).toEqual(originalPacket.versions[0]);
  await manager.reload();
  await status.click();
  await manager.getByRole("button", { name: "Request unwind review", exact: true }).click();
  await unwind.getByLabel("Reason").fill("Synthetic request for manager review only.");
  await unwind.getByRole("checkbox").check();
  await unwind.getByRole("button", { name: "Request unwind review", exact: true }).click();
  await expect(manager.getByRole("heading", { name: "Unwind review pending" })).toBeVisible({ timeout: 30000 });
  await staff.reload();
  await expect(staff.getByRole("heading", { name: "Unwind review pending" })).toBeVisible();
  await expect(staff.getByRole("link", { name: "Edit this deal" })).toHaveCount(0);
  expect(await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "PENDING", dealNumber: draft.dealNumber });
  expect(await prisma.salesDocumentJacket.findUniqueOrThrow({ where: { id: jacketId } })).toMatchObject({ state: "UNWIND_PENDING" });
  expect(await prisma.salesDocumentPacketVersion.count({ where: { jacketId } })).toBe(2);
});
