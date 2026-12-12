import { randomUUID } from "node:crypto";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, expect, it } from "vitest";

const enabled = process.env.RUN_REPAIR_INVOICE_DB_REGRESSION === "true";
let disconnect: (() => Promise<void>) | undefined;
afterAll(async () => { await disconnect?.(); });

it.runIf(enabled)("attaches, reads and imports one invoice atomically on the exact repair order", async () => {
  const url = new URL(process.env.DATABASE_URL ?? "invalid:");
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== "127.0.0.1" || url.port !== "55436" || url.pathname !== "/paperwork_test") {
    throw new Error("Use the disposable local paperwork_test database on port 55436.");
  }
  const [{ prisma }, invoice] = await Promise.all([import("@/server/db/client"), import("@/server/repair-parts-invoice/service")]);
  disconnect = () => prisma.$disconnect();
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const { id: organizationId } = await prisma.organization.findUniqueOrThrow({ where: { code: "TIME_MOTOR_SALES" } });
  const { id: locationId } = await prisma.location.findUniqueOrThrow({ where: { organizationId_code: { organizationId, code: "TMS-MSP-01" } } });
  const manager = await prisma.user.findUniqueOrThrow({ where: { email: "morgan.manager@local.test" } });
  const actor = { ...manager, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
  for (const code of ["VEHICLE_OPERATIONS_MASTER", "VEHICLE_360"]) {
    const flag = { organizationId, locationId, code };
    const enabled = { mode: "GENERAL", rolloutPercent: 100, allowedUserIds: [] } as const;
    await prisma.vehicleOperationsFeatureFlag.upsert({
      where: { organizationId_locationId_code: flag },
      create: { ...flag, ...enabled, allowedUserIds: [] },
      update: { ...enabled, allowedUserIds: [] },
    });
  }
  const now = new Date();
  const makeOrder = async (suffix: string) => {
    const name = `SYN-INVOICE-${tag}-${suffix}`;
    const customer = await prisma.customer.create({ data: { organizationId, customerNumber: name, displayName: "Synthetic parts invoice" } });
    const vehicle = await prisma.vehicle.create({ data: { organizationId, vehicleNumber: name } });
    const owned = { organizationId, locationId, vehicleId: vehicle.id, customerId: customer.id, origin: "CUSTOMER_REPAIR", intakeSource: "WALK_IN" } as const;
    const visit = await prisma.serviceVisit.create({ data: { ...owned, arrivedAt: now, concernSummary: "Synthetic parts invoice regression", consentStatus: "NOT_REQUIRED", transportMode: "DROP_OFF", createdByUserId: manager.id } });
    return prisma.repairOrder.create({ data: { ...owned, serviceVisitId: visit.id, repairOrderNumber: name, openedAt: now, stageStartedAt: now, targetAt: now, ownerUserId: manager.id, nextAction: "Synthetic only" } });
  };
  const order = await makeOrder("OPEN"), other = await makeOrder("OTHER");
  console.info(`Synthetic local review order: ${order.id}`);
  const build = async (reference: string, skus: [string, string], note = "") => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage();
    [
      `Vendor: Synthetic Parts ${tag}`, `Invoice #: ${reference}`, "Invoice date: 01/06/2025",
      "Part number | Description | Qty | Unit cost | Line total",
      `${skus[0]} | Front bracket | 2 | 50.10 | 100.20`,
      `${skus[1]} | Retainer clip | 1 | 10.00 | 10.00`,
      "Subtotal: 110.20", "Tax: 8.00", "Total: 118.20", note,
    ].forEach((line, index) => page.drawText(line, { x: 45, y: 760 - index * 24, font, size: 12 }));
    return new File([new Uint8Array(await pdf.save())], "synthetic-parts-invoice.pdf", { type: "application/pdf" });
  };
  const attach = async (id: string, file: File, key = randomUUID()) => {
    const body = new FormData();
    body.set("file", file);
    body.set("idempotencyKey", key);
    return invoice.attachPartsInvoice(actor, id, body);
  };
  const file = await build(`I-${tag}`, [`${tag}-A`, `${tag}-B`]);
  const key = randomUUID();
  const evidence = await attach(order.id, file, key);
  expect(evidence.status).toBe("AVAILABLE");
  expect((await attach(order.id, file, key)).id).toBe(evidence.id);
  await expect(invoice.getAttachedPartsInvoiceOriginal(actor, order.id, evidence.id)).resolves.toMatchObject({ contentType: "application/pdf" });
  await expect(invoice.getAttachedPartsInvoiceOriginal(null, order.id, evidence.id)).rejects.toMatchObject({ status: 401 });
  await expect(invoice.readAttachedPartsInvoice(actor, other.id, evidence.id)).rejects.toMatchObject({ status: 404 });
  const read = await invoice.readAttachedPartsInvoice(actor, order.id, evidence.id);
  expect(read.lines.map(line => [line.partNumber, line.quantity, line.unitCost, line.amount])).toEqual([
    [`${tag}-A`, "2", "50.10", "100.20"], [`${tag}-B`, "1", "10.00", "10.00"],
  ]);
  const fields = Object.fromEntries(read.fields.map(field => [field.key, field.value]));
  const review = { evidenceId: evidence.id, confirmed: true, vendor: fields.merchant, reference: fields.reference,
    purchaseOrder: "", date: fields.businessDate, subtotal: fields.subtotal, tax: fields.tax, total: fields.amount, lines: read.lines };
  await expect(invoice.saveRepairPartsInvoice(actor, other.id, review)).rejects.toMatchObject({ status: 404 });
  await expect(invoice.saveRepairPartsInvoice(actor, order.id, { ...review, confirmed: false })).rejects.toThrow("Confirm");
  const [first, second] = await Promise.all([invoice.saveRepairPartsInvoice(actor, order.id, review), invoice.saveRepairPartsInvoice(actor, order.id, review)]);
  expect([first.duplicate, second.duplicate].sort()).toEqual([false, true]);
  expect(first.saved.purchases.map(item => item.id)).toEqual(second.saved.purchases.map(item => item.id));
  expect((await invoice.getRepairPartsInvoice(actor, order.id)).imports).toMatchObject([{ evidenceId: evidence.id, partsTotalCents: 11020, taxCents: 800, invoiceTotalCents: 11820 }]);
  const purchaseIds = first.saved.purchases.map(item => item.id);
  expect(await prisma.partPurchaseOrder.findMany({ where: { id: { in: purchaseIds }, requisition: { demand: { repairOrderId: order.id } } }, orderBy: { orderedTotalCents: "asc" }, select: { orderedTotalCents: true, receivedTotalCents: true } })).toEqual([
    { orderedTotalCents: 1000, receivedTotalCents: 0 }, { orderedTotalCents: 10020, receivedTotalCents: 0 },
  ]);
  expect(await prisma.partReceipt.count({ where: { purchaseOrderId: { in: purchaseIds } } })).toBe(0);
  expect((await prisma.repairOrder.findUniqueOrThrow({ where: { id: order.id } })).stage).toBe(order.stage);

  const otherAttachment = await attach(other.id, file);
  await expect(invoice.saveRepairPartsInvoice(actor, other.id, { ...review, evidenceId: otherAttachment.id })).rejects.toThrow("another repair order");
  const rescanned = await attach(order.id, await build(`I-${tag}`, [`${tag}-C`, `${tag}-D`], "Second scan"));
  await expect(invoice.saveRepairPartsInvoice(actor, order.id, { ...review, evidenceId: rescanned.id })).rejects.toThrow("invoice number");
  const overlap = await attach(order.id, await build(`R-${tag}`, [`${tag}-NEW`, `${tag}-A`]));
  await expect(invoice.saveRepairPartsInvoice(actor, order.id, {
    ...review, reference: `R-${tag}`, evidenceId: overlap.id,
    lines: [{ ...read.lines[0], partNumber: `${tag}-NEW` }, { ...read.lines[1], partNumber: `${tag}-A` }],
  })).rejects.toThrow("purchase is already recorded");
  expect(await prisma.part.count({ where: { organizationId, partNumber: `${tag}-NEW` } })).toBe(0);
  await prisma.repairOrder.update({ where: { id: other.id }, data: { closedAt: now, stage: "CANCELLED", operatingState: "CLOSED" } });
  await expect(invoice.saveRepairPartsInvoice(actor, other.id, { ...review, evidenceId: otherAttachment.id })).rejects.toThrow("closed");
}, 60_000);
