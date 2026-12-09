import { randomUUID } from "node:crypto";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { afterEach, it, expect, vi } from "vitest";
import { record } from "@/lib/deal-dashboard-enterprise";
import { paperworkRows, tradeReconciliationReminder, tradeWorksheet } from "@/features/retail-dms/workbench-model";

afterEach(() => vi.unstubAllEnvs());

// Opt in only from the synthetic local preview bootstrap that created this exact database.
it.runIf(process.env.RETAIL_DMS_WORKBENCH_INTEGRATION === "1")("persists a trade, title correction and promised-repair follow-up on one synthetic jacket", async () => {
  const { createPrismaAuthStore } = await import("@/server/auth/store");
  const { prisma } = await import("@/server/db/client");
  const { saveDealDeskDraft } = await import("@/server/sales-documents/deal-drafts");
  const { manageDealOperations } = await import("@/server/sales-documents/dashboard-operations");
  const { createSalesDocumentJacket, getSalesDocumentJacket, saveSalesDocument, updateSalesDocumentJacket } = await import("@/server/sales-documents/service");
  const { updateTaskStatus } = await import("@/server/services/task-status-service");
  const endpoint = new URL(process.env.DATABASE_URL || "");
  expect([endpoint.hostname, endpoint.pathname, endpoint.port, endpoint.username, process.env.RETAIL_DMS_PILOT])
    .toEqual(["127.0.0.1", "/dispatch_retail_browser", process.env.RETAIL_DMS_PREVIEW_DATABASE_PORT, "retail_preview", "on"]);
  expect(process.env.DOCUMENT_LIBRARY_ORGANIZATION_ID).toBe("org-time-motor-sales");
  vi.stubEnv("RETAIL_DMS_SHARED_CASH_TERMS", "on");
  const manager = await createPrismaAuthStore(prisma).findUserByEmail("morgan.manager@local.test");
  const coordinator = await createPrismaAuthStore(prisma).findUserByEmail("avery.ops@local.test");
  if (!manager || !coordinator) throw new Error("Synthetic pilot actors missing");
  const seed = await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id: "retail-dms-preview-cash" } });
  const id = "retail-proof-" + randomUUID();
  const due = new Date(Date.now() + 86400000).toISOString();
  const draftInput = { id, customerId: seed.customerId, pathway: seed.pathway, customerName: seed.customerName, vehicleReference: seed.vehicleReference };
  const jacket = await createSalesDocumentJacket(manager, { ...draftInput, dealReference: id });
  const snapshot = { ...record(seed.snapshot), jackets: { "retail-sale": jacket.id }, references: { "retail-sale": id },
    "retail-sale:cashSaleFacts": { tradeAllowance: "1800", tradePayoff: "300", tradeVin: "1HGCM82633A004352",
      tradeVehicle: "Synthetic trade", promises: "Replace mirror", promiseDue: due.slice(0,10) } };
  const draft = await saveDealDeskDraft(manager, { ...draftInput, revision: 0, snapshot });
  expect(tradeWorksheet(record(draft.snapshot), draft.pathway)).toMatchObject({ equity: "$1,500.00", blockers: [] });
  await expect(saveDealDeskDraft(manager, { ...draftInput, revision: 0, snapshot })).rejects.toThrow(/changed/i);

  let view = await updateSalesDocumentJacket(manager, jacket.id, { action: "SET_PAPERWORK_WORK_STATUS", revision: jacket.revision,
    requirementId: "title-assignment", workStatus: "CORRECTION", note: "Synthetic rejected filing needs corrected proof" });
  expect(paperworkRows(view).find(row => row.id === "title-assignment")?.state).toBe("Needs correction");
  const pdf = await PDFDocument.create(); pdf.addPage();
  view = await saveSalesDocument(manager, jacket.id, { fileName: "synthetic-corrected-title.pdf", contentType: "application/pdf",
    bytes: await pdf.save(), documentType: "title-assignment", expectedRevision: view.revision });
  view = await updateSalesDocumentJacket(manager, jacket.id, { action: "REVIEW", revision: view.revision,
    documentId: view.documents[0].id, documentType: "title-assignment" });
  expect(paperworkRows(await getSalesDocumentJacket(manager, jacket.id)).find(row => row.id === "title-assignment")?.state).toBe("Reviewed");
  const operation = { draftId: id, jacketId: view.id, draftRevision: draft.revision, jacketRevision: view.revision };
  await manageDealOperations(manager, { ...operation, operationKey: randomUUID(), action: "DEAL_MILESTONE",
    dimension: "TITLE", state: "VERIFIED", reference: "SYN-ACCEPTANCE", reason: "Synthetic corrected filing confirmation reviewed" });
  const reminder = { ...operation, action: "DEAL_REMINDER", operationKey: randomUUID(), title: "Complete promised mirror replacement", dueAt: due, assignedUserId: manager.id };
  const first = await manageDealOperations(manager, reminder);
  expect(await manageDealOperations(manager, reminder)).toEqual(first);
  const taskId = String(first.taskId);
  await updateTaskStatus(manager, taskId, { status: "COMPLETED", progressNote: "Synthetic promised mirror replacement completed." });
  const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  expect(task.status).toBe("COMPLETED");
  expect(record(record(task.templateSnapshot).dealDashboard).draftId).toBe(id);
  const final = await getSalesDocumentJacket(manager, jacket.id);
  expect(final.history.map(event => event.action)).toEqual(expect.arrayContaining(["SET_PAPERWORK_WORK_STATUS", "DOCUMENT_REVIEWED", "DEAL_MILESTONE_RECORDED"]));
  const { readRetailWorkbench } = await import("@/server/retail-dms/workbench");
  const trade = tradeWorksheet(record(draft.snapshot), draft.pathway);
  const suggested = trade && tradeReconciliationReminder(draft.dealNumber, draft.vehicleReference, trade);
  if (!suggested) throw new Error("Expected trade reconciliation");
  const accountingTask = await manageDealOperations(manager, { ...operation, action: "DEAL_REMINDER",
    operationKey: randomUUID(), dueAt: due, assignedUserId: manager.id, ...suggested });
  const storedTask = await prisma.task.findUniqueOrThrow({ where: { id: String(accountingTask.taskId) } });
  expect(record(record(storedTask.templateSnapshot).dealDashboard)).toMatchObject({ draftId: id, jacketId: view.id });
  expect(storedTask.description).toContain("$1,500.00");
  const model = await readRetailWorkbench(manager, id);
  expect(model?.trade?.equity).toBe("$1,500.00");
  expect(model?.followups.find(row => row.id === taskId)?.status).toBe("COMPLETED");
  expect(model?.evidence?.title).toMatch(/verified/i);
  expect(model?.promise?.text).toBe("Replace mirror");
  const shared = await readRetailWorkbench(coordinator, id);
  expect(shared?.owner).toBe(manager.name);
  expect(shared?.own).toBe(false);
  if (!shared?.operationsAllowed) expect(shared?.evidence).toBeNull();
  expect(await readRetailWorkbench({ ...coordinator, dealsRestricted: true }, id)).toBeNull();

  const { manageDealLifecycle } = await import("@/server/sales-documents/deal-lifecycle");
  const { getSalesDocumentContent, exportSalesDocumentPacket } = await import("@/server/sales-documents/service");
  const signedForm = await PDFDocument.create();
  signedForm.addPage().drawText("Synthetic signed trade record: allowance 1800, payoff 300.");
  const originalBytes = Buffer.from(await signedForm.save());
  let original = await saveSalesDocument(manager, jacket.id, { fileName: "synthetic-trade.pdf", contentType: "application/pdf",
    documentType: "trade-documents", bytes: originalBytes, signed: true, expectedRevision: final.revision });
  const signedTradeId = original.documents.find(document => document.type === "trade-documents")!.id;
  original = await updateSalesDocumentJacket(manager, jacket.id, { action: "REVIEW", revision: original.revision,
    documentType: "trade-documents", documentId: signedTradeId, signed: true });
  const sold = await manageDealLifecycle(manager, { action: "MARK_SOLD", id, revision: draft.revision, jacketId: jacket.id,
    jacketRevision: original.revision });
  const initialFinish = await manageDealLifecycle(manager, { action: "FINISH", id, revision: sold.revision, jacketId: jacket.id, jacketRevision: original.revision });
  const finalized = await getSalesDocumentJacket(manager, jacket.id);
  expect(finalized.versions.map(version => version.version)).toEqual([1]);
  const pending = await manageDealLifecycle(manager, { action: "MOVE_PENDING", id, revision: initialFinish.revision, jacketId: jacket.id,
    jacketRevision: finalized.revision, note: "Correct synthetic trade payoff from $300 to $400", confirmed: true });
  const beforeCorrection = await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id } });
  const liveSnapshot = record(beforeCorrection.snapshot);
  const corrected = await saveDealDeskDraft(manager, { ...draftInput, revision: pending.revision, status: "PENDING",
    snapshot: { ...liveSnapshot, "retail-sale:cashSaleFacts": { ...record(liveSnapshot["retail-sale:cashSaleFacts"]), tradePayoff: "400" } } });
  let currentPacket = await getSalesDocumentJacket(manager, jacket.id);
  const correctedForm = await PDFDocument.create();
  correctedForm.addPage().drawText("Synthetic corrected trade record: allowance 1800, payoff 400.");
  const correctedBytes = Buffer.from(await correctedForm.save());
  currentPacket = await saveSalesDocument(manager, jacket.id, { fileName: "corrected-trade.pdf", contentType: "application/pdf",
    documentType: "trade-documents", bytes: correctedBytes, signed: true, expectedRevision: currentPacket.revision });
  const replacement = currentPacket.documents.find(document => document.fileName === "corrected-trade.pdf")!;
  currentPacket = await updateSalesDocumentJacket(manager, jacket.id, { action: "REVIEW", revision: currentPacket.revision,
    documentId: replacement.id, documentType: "trade-documents", signed: true });
  const resold = await manageDealLifecycle(manager, { action: "MARK_SOLD", id, revision: corrected.revision, jacketId: jacket.id,
    jacketRevision: currentPacket.revision, confirmed: true });
  expect(resold.status).toBe("SOLD");
  const freshDeal = await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id } });
  expect(tradeWorksheet(record(freshDeal.snapshot), freshDeal.pathway)?.equity).toBe("$1,400.00");
  expect(JSON.stringify(freshDeal.statusHistory)).toContain("CORRECTIONS_SAVED");
  expect(JSON.stringify(freshDeal.statusHistory)).toContain("Correct synthetic trade payoff");
  expect((await getSalesDocumentContent(manager, jacket.id, signedTradeId)).bytes.equals(originalBytes)).toBe(true);
  await manageDealLifecycle(manager, { action: "FINISH", id, revision: resold.revision, jacketId: jacket.id, jacketRevision: currentPacket.revision });
  const v1 = unzipSync((await exportSalesDocumentPacket(manager, jacket.id, 1, false)).bytes);
  const v2 = unzipSync((await exportSalesDocumentPacket(manager, jacket.id, 2, false)).bytes);
  const originalName = Object.keys(v1).find(name => name.endsWith("-synthetic-trade.pdf"))!;
  const correctedName = Object.keys(v2).find(name => name.endsWith("-corrected-trade.pdf"))!;
  expect(Buffer.from(v1[originalName]).equals(originalBytes)).toBe(true);
  expect(v1[correctedName]).toBeUndefined();
  expect(Buffer.from(v2[correctedName]).equals(correctedBytes)).toBe(true);

  // Synthetic historical inconsistencies must fail closed in the read model.
  await prisma.documentLibraryAuditEvent.create({ data: { organizationId: seed.organizationId, packetId: view.packetId,
    actorUserId: manager.id, subjectType: "DEAL", subjectId: "other-synthetic-draft", action: "DEAL_FINANCIAL_RECORDED",
    idempotencyKey: randomUUID(), note: "Synthetic mismatched receipt", metadata: { kind: "PAYMENT", amountCents: 12000,
      businessDate: "2026-01-01", receiptMethod: "CASH" } } });
  expect((await readRetailWorkbench(manager, id))?.evidence?.payment).toContain("Conflicting deal references");
  const otherRef = "alternate-" + id;
  await createSalesDocumentJacket(manager, { ...draftInput, dealReference: otherRef });
  await prisma.dealDeskDraft.update({ where: { id }, data: { snapshot: { ...snapshot,
    references: { "retail-sale": id, oldPacket: otherRef } } } });
  const ambiguous = await readRetailWorkbench(manager, id);
  expect(ambiguous?.action.label).toBe("Manager review");
  expect(ambiguous?.packetHref).toBeNull();
  expect(ambiguous?.cashTerms?.editable).toBeFalsy();
}, 60000);
