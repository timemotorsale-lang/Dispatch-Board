import { test, expect } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { randomUUID } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";

test("a sold deal without a packet opens paperwork for that exact deal", async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_CAMERA_PREVIEW !== "isolated" || process.env.PLAYWRIGHT_BASE_URL !== "http://127.0.0.1:3212", "Requires the isolated local preview.");
  test.setTimeout(90000);
  const endpoint = "/api/crm/v1/deal-drafts";
  const connection = new URL(process.env.DATABASE_URL!);
  if (connection.hostname !== "127.0.0.1" || connection.port !== "55435" || connection.pathname !== "/camera_preview") throw new Error("Isolated database required.");
  expect((await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } })).ok()).toBe(true);
  const customerName = `Sold Paperwork Preview ${Date.now()}`;
  async function soldDeal(vehicleReference: string) {
    const id = randomUUID();
    const db = new PrismaClient();
    try {
      await db.vehicle.create({ data: { organizationId: "org-time-motor-sales", vehicleNumber: vehicleReference, make: "Synthetic" } });
    } finally { await db.$disconnect(); }
    const created = await page.request.post(endpoint, { data: { id, revision: 0, pathway: "retail-sale", customerName, vehicleReference, snapshot: { "desk:form": { vehicle: vehicleReference } } } });
    expect(created.ok(), await created.text()).toBe(true);
    const draft = await created.json();
    const marked = await page.request.patch(endpoint, { data: { id, revision: draft.revision, action: "MARK_SOLD" } });
    expect(marked.ok(), await marked.text()).toBe(true);
    const sold = await marked.json();
    expect(sold.jacketId).toBeNull();
    return sold;
  }
  const firstVehicle = `Synthetic Blue Sedan ${randomUUID().slice(0, 6)}`;
  const otherVehicle = `Synthetic White SUV ${randomUUID().slice(0, 6)}`;
  const first = await soldDeal(firstVehicle);
  const other = await soldDeal(otherVehicle);
  const listing = `/crm-next/deals?area=all&search=${encodeURIComponent(customerName)}`;
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  await page.goto(listing);
  const row = page.getByRole("row").filter({ hasText: firstVehicle });
  await row.getByRole("link", { name: `Open deal paperwork for ${customerName}`, exact: true }).click();
  const target = `/sales-documents?draftId=${first.id}`;
  await expect(page).toHaveURL(url => url.pathname + url.search === target);
  await expect(page.getByRole("heading", { name: "Sold paperwork", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: customerName, exact: true })).toBeVisible();
  await expect(page.getByText(firstVehicle, { exact: true })).toBeVisible();
  await expect(page.getByText(otherVehicle, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save draft", exact: true })).toHaveCount(0);
  const read = async (id: string) => (await page.request.get(`${endpoint}?view=operations&draftId=${id}`)).json();
  expect(await read(first.id)).toMatchObject({ jacketId: null, draftRevision: first.revision });
  await page.getByRole("button", { name: "Start paperwork checklist", exact: true }).click();
  await expect(page.getByRole("region", { name: "Required documents and proofs" })).toBeVisible();
  await expect(page).toHaveURL(url => url.pathname + url.search === target);
  await expect(page.getByRole("button", { name: "Camera / scan", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Finalize packet", exact: true })).toBeDisabled();
  const prepared = await read(first.id);
  expect(prepared.jacketId).toBeTruthy();
  const packetUrl = `/api/sales-documents/${prepared.jacketId}`;
  const packet = await (await page.request.get(packetUrl)).json();
  expect(packet).toMatchObject({ customerName, vehicleReference: firstVehicle });
  expect(await read(other.id)).toMatchObject({ jacketId: null, draftRevision: other.revision });
  await page.reload();
  await expect(page.getByRole("heading", { name: customerName, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start paperwork checklist", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Uploaded documents" })).toBeVisible();
  expect((await read(first.id)).jacketId).toBe(prepared.jacketId);
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Synthetic paperwork proof");
  const buffer = Buffer.from(await pdf.save());
  let current = packet;
  for (const item of packet.requirements.filter((requirement: { required: boolean }) => requirement.required)) {
    const file = `${item.id}.pdf`;
    const uploaded = await page.request.post(`${packetUrl}/documents`, { multipart: { documentType: item.id, revision: String(current.revision), file: { name: file, mimeType: "application/pdf", buffer } } });
    expect(uploaded.ok(), await uploaded.text()).toBe(true);
    current = await uploaded.json();
    const reviewed = await page.request.patch(packetUrl, { data: { action: "REVIEW", revision: current.revision, documentId: current.documents.find((doc: { fileName: string }) => doc.fileName === file).id, signed: item.signed } });
    expect(reviewed.ok(), await reviewed.text()).toBe(true);
    current = await reviewed.json();
  }
  // Simulate an older deal whose packet exists under its canonical reference
  // but whose saved draft link was never written.
  const db = new PrismaClient();
  try {
    const saved = await db.dealDeskDraft.findUniqueOrThrow({ where: { id: first.id } });
    const snapshot = Object.fromEntries(Object.entries(saved.snapshot as Prisma.JsonObject).filter(([key]) => !["jackets", "references"].includes(key))) as Prisma.InputJsonObject;
    await db.dealDeskDraft.update({ where: { id: first.id }, data: { snapshot } });
  } finally { await db.$disconnect(); }
  expect((await read(first.id)).jacketId).toBeNull();
  await page.reload();
  await page.getByRole("button", { name: "Finalize packet", exact: true }).click();
  const finish = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === "PATCH");
  await page.getByRole("button", { name: "Finalize packet", exact: true }).last().click();
  const finished = await finish;
  expect(finished.ok(), await finished.text()).toBe(true);
  await expect(page.getByText("Paperwork finalized for this sold deal.", { exact: true })).toBeVisible();
  expect((await read(first.id)).jacketId).toBe(prepared.jacketId);
  await page.getByRole("button", { name: "Open addendum", exact: true }).click();
  await page.getByLabel("Addendum reason").fill("Synthetic correction");
  await page.getByRole("button", { name: "Open addendum", exact: true }).last().click();
  await page.getByRole("button", { name: "Finalize packet", exact: true }).click();
  await page.getByRole("button", { name: "Finalize packet", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "Final Packets (2)", exact: true })).toBeVisible();
  await expect(page).toHaveURL(url => url.pathname + url.search === target);
  await expect(page.getByRole("heading", { name: customerName, exact: true })).toBeVisible();
  expect(await read(other.id)).toMatchObject({ jacketId: null, draftRevision: other.revision });
  console.log(`[sold-paperwork-preview] ${listing} | ${target} | /sales-documents?draftId=${other.id}`);
});

test("staff can save, review, finalize and retrieve test-drive checkout and return packets", async ({ page }) => {
  test.setTimeout(90000);
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  await page.goto("/login");
  await page.getByLabel("Email").fill("morgan.manager@local.test");
  await page.getByLabel("Password", { exact: true }).fill("dispatch123!");
  const signedIn = page.waitForResponse((response) => response.url().endsWith("/api/auth/login"));
  await page.getByRole("button", { name: "Sign in" }).click();
  expect((await signedIn).ok()).toBe(true);
  await page.goto("/sales-documents");
  await page.getByRole("button", { name: "New jacket" }).click();
  const dialog = page.getByRole("dialog", { name: "New deal jacket" });
  const customerName = `Sales Documents E2E ${Date.now()}`;
  await dialog.getByLabel("Pathway").selectOption("test-drive");
  await dialog.getByLabel("Customer", { exact: true }).fill(customerName);
  await dialog.getByLabel("Vehicle", { exact: true }).fill("Verification vehicle");
  const created = page.waitForResponse((response) => response.url().endsWith("/api/sales-documents") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Create jacket" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  let jacket = await response.json();
  const url = `/api/sales-documents/${jacket.id}`;
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Sales Documents E2E evidence");
  const bytes = Buffer.from(await pdf.save());
  await page.getByRole("region", { name: "Required documents and proofs" }).getByRole("button", { name: "Upload / scan Signed test-drive agreement", exact: true }).click();
  const uploadForm = page.getByRole("region", { name: "Upload deal proof" });
  await uploadForm.getByLabel("Proof file", { exact: true }).setInputFiles({ name: "signed-agreement.pdf", mimeType: "application/pdf", buffer: bytes });
  await uploadForm.getByLabel("Signed copy", { exact: false }).check();
  const uploaded = page.waitForResponse((result) => result.url().endsWith(`${url}/documents`));
  await uploadForm.getByRole("button", { name: "Upload proof", exact: true }).click();
  expect((await uploaded).status()).toBe(201);
  const files = page.getByRole("region", { name: "Uploaded documents" });
  await expect(files.getByRole("link", { name: "signed-agreement.pdf", exact: true })).toBeVisible();
  await files.locator("summary").filter({ hasText: /^File actions$/ }).click();
  await files.getByRole("button", { name: "Review & accept", exact: true }).click();
  await page.getByRole("checkbox", { name: /I checked the correct customer/ }).check();
  await page.getByLabel("Required signatures verified").check();
  const reviewed = page.waitForResponse((result) => result.url().endsWith(url) && result.request().method() === "PATCH");
  await page.getByRole("button", { name: "Accept reviewed document" }).click();
  jacket = await (await reviewed).json();
  const agreementId = jacket.documents[0].id;

  async function update(data: Record<string, unknown>, status = 200) {
    const result = await page.request.patch(url, { data: { ...data, revision: jacket.revision } });
    expect(result.status(), await result.text()).toBe(status);
    if (status === 200) jacket = await result.json();
  }
  async function saveAndReview(type: string) {
    const result = await page.request.post(`${url}/documents`, { multipart: { documentType: type, revision: String(jacket.revision), file: { name: `${type}.pdf`, mimeType: "application/pdf", buffer: bytes } } });
    expect(result.status()).toBe(201);
    jacket = await result.json();
    await update({ action: "REVIEW", documentId: jacket.documents[0].id, signed: false });
  }
  await update({ action: "FINALIZE" }, 409);
  for (const type of ["driver-license", "insurance-proof", "release-condition"]) await saveAndReview(type);
  await update({ action: "FINALIZE", note: "E2E checkout" });
  expect(jacket.state).toBe("CHECKED_OUT");
  expect(jacket.phase).toBe("RETURN");
  await update({ action: "REVIEW", documentId: agreementId }, 409);
  for (const type of ["return-condition", "return-receipt"]) await saveAndReview(type);
  await update({ action: "FINALIZE", note: "E2E return" });
  expect(jacket.state).toBe("CLOSED");
  expect(jacket.versions).toHaveLength(2);
  await update({ action: "NOTE", note: "Customer follow-up recorded after return." });
  expect(jacket.state).toBe("CLOSED");
  expect(jacket.versions).toHaveLength(2);
  expect(jacket.history.some((event: { action: string; note: string }) => event.action === "STAFF_UPDATE" && event.note === "Customer follow-up recorded after return.")).toBe(true);
  const exported = await page.request.get(`${url}/export?version=1&format=pdf`);
  expect(exported.ok()).toBe(true);
  expect((await PDFDocument.load(await exported.body())).getPageCount()).toBe(4);
  expect((await page.request.get(`${url}/export?version=2&format=zip`)).ok()).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: customerName, exact: true })).toBeVisible();
  await expect(files.getByRole("link", { name: "signed-agreement.pdf", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Camera / scan", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Final Packets (2)" }).click();
  await expect(page.getByText("Version 1 · checkout", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("sales-documents-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("sales-documents-mobile.png"), fullPage: true });
  await update({ action: "ADDENDUM", note: "E2E amendment" });
  await update({ action: "REVIEW", documentId: agreementId }, 409);
  expect(jacket.versions).toHaveLength(2);
});

test("anonymous requests cannot retrieve Sales Documents", async ({ request }) => {
  expect((await request.get("/api/sales-documents")).status()).toBe(401);
});

test("deal status opens the full paperwork page and attaches to the exact packet", async ({ page }) => {
  test.setTimeout(90000);
  test.skip(process.env.PLAYWRIGHT_CAMERA_PREVIEW !== "isolated" || process.env.PLAYWRIGHT_BASE_URL !== "http://127.0.0.1:3212", "Requires the isolated local preview.");
  const login = await page.request.post("/api/auth/login", { data: { email: "morgan.manager@local.test", password: "dispatch123!" } });
  expect(login.ok()).toBe(true);
  const customerName = `Paperwork Preview ${Date.now()}`;
  const created = await page.request.post("/api/sales-documents", { data: { pathway: "lease-to-own", customerName, vehicleReference: "Synthetic Toyota RAV4" } });
  expect(created.status()).toBe(201);
  const jacket = await created.json();
  const deals = `/crm-next/deals?area=all&search=${encodeURIComponent(customerName)}`;
  await page.route("**/api/coo-workbook/rhythm*", route => route.fulfill({ status: 503, json: {} }));
  await page.goto(deals);
  await page.getByRole("link", { name: `Open deal paperwork for ${customerName}`, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sales-documents\\?jacketId=${jacket.id}$`));
  await expect(page.getByRole("heading", { name: "Deal paperwork", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: customerName, exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Required documents and proofs" })).toContainText("Missing");
  await page.getByRole("button", { name: "Camera / scan", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Scan a document" })).toBeVisible();
  await page.getByRole("button", { name: "Close camera", exact: true }).click();
  await page.getByRole("button", { name: "Close document scanner" }).click();
  await expect(page.getByText("Continue scanning on a phone", { exact: true })).toBeVisible();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Close scanner", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const checklist = page.getByRole("region", { name: "Required documents and proofs" });
  await checklist.getByRole("button", { name: "Upload / scan Signed lease agreement", exact: true }).click();
  const upload = page.getByRole("region", { name: "Upload deal proof" });
  await expect(upload.getByRole("combobox")).toHaveValue("lease-agreement");
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Synthetic paperwork preview");
  await upload.getByLabel("Proof file").setInputFiles({ name: "synthetic-lease.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()) });
  await upload.getByRole("button", { name: "Upload proof", exact: true }).click();
  const files = page.getByRole("region", { name: "Uploaded documents" });
  await expect(files.getByRole("link", { name: "synthetic-lease.pdf", exact: true })).toHaveAttribute("href", new RegExp(`/api/sales-documents/${jacket.id}/documents/`));
  await expect(files).toContainText("Needs staff review");
  await page.reload();
  await expect(files.getByRole("link", { name: "synthetic-lease.pdf", exact: true })).toBeVisible();
  await expect(checklist).toContainText("Uploaded — review needed");
  const photo = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640; canvas.height = 480;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff"; context.fillRect(0, 0, 640, 480);
    context.fillStyle = "#222"; context.fillText("Synthetic scan", 50, 50);
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  const packetApi = `/api/sales-documents/${jacket.id}`;
  async function capture(name: string) {
    await page.getByRole("button", { name: "Camera / scan", exact: true }).click();
    await page.getByRole("button", { name: "Close camera", exact: true }).click();
    const scanner = page.getByRole("dialog", { name: "Scan a document" });
    await scanner.locator('input[type="file"]:not([capture])').setInputFiles({ name: "page.png", mimeType: "image/png", buffer: photo });
    await scanner.getByRole("button", { name: "Full photo" }).click();
    await scanner.getByRole("button", { name: "Keep page" }).click();
    await scanner.getByRole("button", { name: /Create PDF/ }).click();
    await page.getByLabel("Document name", { exact: true }).fill(name);
    await page.getByRole("checkbox", { name: /I checked every page/ }).check();
  }
  await capture("synthetic-scan");
  await page.getByRole("button", { name: "Final Packets (0)", exact: true }).click();
  await page.getByRole("button", { name: "Working Documents", exact: true }).click();
  await expect(page.getByLabel("Document name", { exact: true })).toHaveValue("synthetic-scan");
  const saveScan = page.getByRole("button", { name: "Save scan to this deal", exact: true });
  await page.route(`**${packetApi}/documents`, route => route.fulfill({ status: 409, json: { error: "Packet changed while scanning." } }), { times: 1 });
  await saveScan.click();
  await expect(page.getByRole("alert").filter({ hasText: "Packet changed while scanning." })).toContainText("Retry the same file");
  await saveScan.click();
  await expect(files.getByRole("link", { name: "synthetic-scan.pdf", exact: true })).toBeVisible();

  await capture("unsaved-at-lock");
  const current = await (await page.request.get(packetApi)).json();
  await page.route(`**${packetApi}`, route => route.fulfill({ json: { ...current, state: "CLOSED" } }), { times: 1 });
  await page.route(`**${packetApi}/documents`, route => route.fulfill({ status: 409, json: { error: "Packet finalized while scanning." } }), { times: 1 });
  await saveScan.click();
  await expect(page.getByRole("alert").filter({ hasText: "Packet finalized while scanning." })).toContainText("Download it before closing");
  await expect(saveScan).toBeDisabled();
  await expect(page.getByRole("link", { name: "Download unsaved scan", exact: true })).toHaveAttribute("download", "unsaved-at-lock.pdf");
  const scanHref = await page.getByRole("link", { name: "Download unsaved scan", exact: true }).getAttribute("href");
  expect(scanHref).toMatch(/^blob:/);
  for (const name of ["Back to Deals", "All deal jackets"]) {
    const prompt = page.waitForEvent("dialog");
    const leaving = page.getByRole("link", { name, exact: true }).click();
    await (await prompt).dismiss();
    await leaving;
    await expect(page.getByRole("link", { name: "Download unsaved scan", exact: true })).toHaveAttribute("href", scanHref!);
  }
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Close scanner", exact: true }).click();
  await page.reload();
  async function openReview(fileName: string) {
    const row = files.getByRole("listitem").filter({ has: page.getByRole("link", { name: fileName, exact: true }) });
    await row.locator("summary").filter({ hasText: /^File actions$/ }).click();
    await row.getByRole("button", { name: "Review & accept", exact: true }).click();
  }
  await openReview("synthetic-lease.pdf");
  const acceptForm = page.getByRole("form", { name: "Accept deal document" });
  await acceptForm.getByRole("checkbox", { name: /I checked the correct customer/ }).check();
  await acceptForm.getByRole("checkbox", { name: "Required signatures verified" }).check();
  await acceptForm.getByLabel("Reviewed document type").selectOption("supplemental");
  await expect(acceptForm.getByRole("checkbox", { name: /I checked the correct customer/ })).not.toBeChecked();
  await expect(acceptForm.getByRole("checkbox", { name: "Required signatures verified" })).not.toBeChecked();
  await acceptForm.getByRole("checkbox", { name: /I checked the correct customer/ }).check();
  await acceptForm.getByRole("checkbox", { name: "Required signatures verified" }).check();
  await openReview("synthetic-scan.pdf");
  await expect(acceptForm.getByRole("checkbox", { name: /I checked the correct customer/ })).not.toBeChecked();
  await expect(acceptForm.getByRole("checkbox", { name: "Required signatures verified" })).not.toBeChecked();

  await page.goto("/sales-documents?jacketId=missing-paperwork-jacket&scan=1&requirementId=lease-agreement#deal-document-action");
  await expect(page.getByRole("button", { name: "New jacket", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "All deal jackets", exact: true }).click();
  await page.getByRole("button", { name: customerName, exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Scan a document" })).toHaveCount(0);
  console.log(`[paperwork-preview] ${deals} | /sales-documents?jacketId=${jacket.id}`);
});
