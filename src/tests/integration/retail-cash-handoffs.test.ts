import { PDFDocument } from "pdf-lib";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { moneyToday } from "@/lib/money-resources";

describe.skipIf(process.env.RUN_RETAIL_CASH_PROOF !== "1")("isolated cash sale handoffs", () => {
  it("resumes the same draft and records verified money once on the correct jacket", async () => {
    const target = new URL(process.env.DATABASE_URL ?? "http://invalid");
    if (target.hostname !== "127.0.0.1" || target.port !== "55487" || target.pathname !== "/dispatch_retail_cash_proof" || target.searchParams.get("schema") !== "public") {
      throw new Error("The dedicated synthetic cash-proof database is required.");
    }
    const { readRetailCashTerms, saveRetailCashTerms } = await import("@/server/retail-dms/shared-cash-terms");
    const { manageDealLifecycle } = await import("@/server/sales-documents/deal-lifecycle");
    const { listDealDrafts, saveDealDeskDraft } = await import("@/server/sales-documents/deal-drafts");
    const { createSalesDocumentJacket, getSalesDocumentJacket, saveSalesDocument } = await import("@/server/sales-documents/service");
    const { readRetailCashDelivery } = await import("@/server/retail-dms/cash-delivery");
    const { toAuthenticatedUser } = await import("@/server/auth/store");
    const { createInventoryRetailCompletionRepository } = await import("@/server/inventory-retail-completion/repository");
    const { runRetailCompletionCommand } = await import("@/server/inventory-retail-completion/service");
    const { manageDealOperations, readDealOperations } = await import("@/server/sales-documents/dashboard-operations");
    const { prisma } = await import("@/server/db/client");
    const id = randomUUID();
    const organizationId = "org-time-motor-sales";
    const documentOrg = "default-org";
    const include = { userRoles: { include: { role: { include: { roleDuties: { include: { duty: true } } } } } }, userDuties: { include: { duty: true } } } as const;
    const actor = async (email: string) => toAuthenticatedUser(await prisma.user.findUniqueOrThrow({ where: { email }, include }));
    const eli = await actor("morgan.manager@local.test");
    const ancilla = await actor("avery.ops@local.test");
    const originalShared = process.env.RETAIL_DMS_SHARED_CASH_TERMS;
    process.env.RETAIL_DMS_SHARED_CASH_TERMS = "on";
    process.env.RETAIL_DMS_USER_IDS = [eli.id, ancilla.id].join(",");
    const customer = await prisma.customer.create({ data: { organizationId, customerNumber: id, displayName: "Synthetic cash buyer", ownerUserId: ancilla.id } });
    const dealId = "cash-" + id;
    const vehicle = await prisma.vehicle.create({ data: { organizationId, vehicleNumber: id, stockNumber: id } });
    const common = { organizationId: documentOrg, customerId: customer.id, customerName: customer.displayName, pathway: "retail-sale", vehicleReference: id };
    const loc = "loc-time-motor-sales-minneapolis";
    const now = new Date(), future = new Date(now.getTime() + 86400000);
    const unit = await prisma.inventoryUnit.create({ data: { organizationId, vehicleId: vehicle.id, inventoryNumber: id, lifecycleStage: "FRONTLINE_READY", financialAcquiredAt: now, stageStartedAt: now, ownerUserId: eli.id, locationId: loc, targetAt: future, nextAction: "Synthetic retail proof" } });
    const identity = { customerId: customer.id, vehicleId: vehicle.id };
    const first = await saveDealDeskDraft(eli, { ...common, id: dealId, revision: 0, snapshot: { "desk:identity": identity, "desk:selectedPresetId": "retail-cash-one-pay" } });
    const packetInput = { ...common, dealReference: dealId, stockNumber: id };
    const right = await createSalesDocumentJacket(eli, packetInput);
    expect((await createSalesDocumentJacket(eli, packetInput)).id).toBe(right.id);

    const draft = await saveDealDeskDraft(eli, { ...common, id: dealId, revision: first.revision, snapshot: { "desk:identity": identity, "desk:selectedPresetId": "retail-cash-one-pay", jackets: { "retail-sale": right.id }, references: { old: "competing-" + id } } });
    const savedContext = await prisma.dealWorkflowContext.findUniqueOrThrow({ where: { draftId: dealId } });
    expect(savedContext).toMatchObject({ inventoryUnitId: unit.id, vehicleId: vehicle.id, customerId: customer.id });
    const open = await readRetailCashTerms(ancilla, dealId);
    expect(open).toMatchObject({ editable: true, revision: draft.revision });
    const revision = draft.revision;
    const edits = { revision, fields: { sellingPrice: "5100", rebate: "100" } };
    const signedOut = await actor("jordan.sales@local.test");
    await expect(saveRetailCashTerms(signedOut, dealId, edits)).rejects.toMatchObject({ status: 404 });
    await expect(saveRetailCashTerms(ancilla, dealId, { revision, fields: { ownerUserId: ancilla.id } })).rejects.toMatchObject({ status: 400 });
    process.env.RETAIL_DMS_SHARED_CASH_TERMS = "off";
    expect(await readRetailCashTerms(ancilla, dealId)).toBeNull();
    process.env.RETAIL_DMS_SHARED_CASH_TERMS = "on";
    const locationId = process.env.RETAIL_DMS_LOCATION_ID;
    process.env.RETAIL_DMS_LOCATION_ID = "wrong-site";
    expect(await readRetailCashTerms(ancilla, dealId)).toBeNull();
    process.env.RETAIL_DMS_LOCATION_ID = locationId;
    const otherSite = await prisma.location.create({ data: { organizationId, code: "X-" + id, name: "Synthetic alternate site", timezone: "America/Chicago", city: "Minneapolis", region: "MN" } });
    await prisma.inventoryUnit.update({ where: { id: unit.id }, data: { locationId: otherSite.id } });
    try {
      expect(await readRetailCashTerms(ancilla, dealId)).toBeNull();
      await expect(saveRetailCashTerms(ancilla, dealId, edits)).rejects.toMatchObject({ status: 404 });
    } finally { await prisma.inventoryUnit.update({ where: { id: unit.id }, data: { locationId: loc } }); }
    const membershipKey = { userId_locationId: { userId: eli.id, locationId: loc } };
    const membership = await prisma.userLocationAccess.findUniqueOrThrow({ where: membershipKey });
    await prisma.userLocationAccess.update({ where: membershipKey, data: { validTo: membership.validFrom } });
    try { expect(await readRetailCashTerms(ancilla, dealId)).toBeNull(); }
    finally { await prisma.userLocationAccess.update({ where: membershipKey, data: { validTo: membership.validTo } }); }
    await expect(saveRetailCashTerms(ancilla, dealId, { revision, fields: { sellingPrice: "5100", tradePayoff: "100" } })).rejects.toThrow(/allowance/i);
    await expect(saveRetailCashTerms(ancilla, dealId, { revision, fields: { sellingPrice: "5100", tradeAllowance: "100" } })).rejects.toThrow(/VIN/i);
    const simultaneous = await Promise.allSettled([saveRetailCashTerms(ancilla, dealId, edits), saveRetailCashTerms(ancilla, dealId, edits)]);
    expect(simultaneous.filter(write => write.status === "fulfilled")).toHaveLength(1);
    expect(simultaneous.filter(write => write.status === "rejected")[0]).toMatchObject({ reason: { status: 409 } });
    await expect(saveRetailCashTerms(eli, dealId, { revision, fields: { sellingPrice: "4900" } })).rejects.toMatchObject({ status: 409 });
    for (const viewer of [eli, ancilla]) {
      expect(await readRetailCashTerms(viewer, dealId)).toMatchObject({ fields: { sellingPrice: "5100.00", rebate: "100.00" }, revision: revision + 1 });
    }
    const saved = await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id: dealId } });
    expect(saved.ownerUserId).toBe(eli.id);
    expect(saved.statusHistory).toEqual(expect.arrayContaining([expect.objectContaining({ action: "RETAIL_CASH_TERMS_UPDATED", actorId: ancilla.id })]));
    // The existing transfer workflow also works independently of the shared editor.
    const other = await createSalesDocumentJacket(eli, { ...packetInput, dealReference: "competing-" + id });
    const previous = await PDFDocument.create();
    previous.addPage().drawText("SYNTHETIC former signed worksheet");
    await saveSalesDocument(eli, other.id, { documentType: "sales-agreement", fileName: "former-terms.pdf", contentType: "application/pdf", bytes: await previous.save(), signed: true, expectedRevision: other.revision });
    expect((await readRetailCashTerms(ancilla, dealId))?.editable).toBe(false);
    await expect(saveRetailCashTerms(ancilla, dealId, { revision: saved.revision, fields: { sellingPrice: "2000" } })).rejects.toThrow(/multiple packets/i);
    // Synthetic fixture repair for the independent signing and financial tests below.
    const snapshot = saved.snapshot as Record<string, import("@prisma/client").Prisma.InputJsonValue>;
    await prisma.dealDeskDraft.update({ where: { id: dealId }, data: { snapshot: { ...snapshot, references: {} } } });
    const updatedPacket = await getSalesDocumentJacket(eli, right.id);
    expect(updatedPacket.revision).toBe(right.revision + 1);
    const base = { draftId: dealId, expectedCustomerId: customer.id, draftRevision: saved.revision, jacketRevision: updatedPacket.revision };
    await manageDealOperations(eli, { ...base, action: "DEAL_REASSIGN", operationKey: randomUUID(), assignedUserId: ancilla.id, reason: "Front desk handles paperwork" });
    const reopened = await prisma.dealDeskDraft.findUniqueOrThrow({ where: { id: dealId } });
    expect(reopened.ownerUserId).toBe(ancilla.id);
    expect((await listDealDrafts(ancilla, customer.id)).map(item => item.id)).toContain(dealId);
    await expect(readDealOperations(ancilla, { draftId: dealId, expectedCustomerId: customer.id })).resolves.toBeTruthy();
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("SYNTHETIC signed cash agreement for local workflow testing only");
    await expect(saveSalesDocument(ancilla, right.id, { documentType: "sales-agreement", fileName: "old-terms.pdf", contentType: "application/pdf", bytes: await pdf.save(), signed: true, expectedRevision: right.revision })).rejects.toMatchObject({ status: 409 });
    const signed = await saveSalesDocument(ancilla, right.id, { documentType: "purchase-agreement", fileName: "synthetic-signed.pdf", contentType: "application/pdf", bytes: await pdf.save(), signed: true, expectedRevision: updatedPacket.revision });
    expect((await getSalesDocumentJacket(ancilla, right.id)).documents).toEqual(expect.arrayContaining([expect.objectContaining({ signed: true, source: "MANUAL_UPLOAD" })]));
    await expect(saveRetailCashTerms(eli, dealId, { revision: reopened.revision, fields: { sellingPrice: "9" } })).rejects.toThrow(/signed/i);
    const sold = await manageDealLifecycle(ancilla, { action: "MARK_SOLD", id: dealId, revision: reopened.revision });
    expect(sold.status).toBe("SOLD");
    expect((await manageDealLifecycle(ancilla, { action: "PREPARE_PAPERWORK", id: dealId, revision: sold.revision })).jacketId).toBe(right.id);
    process.env.RETAIL_DMS_USER_IDS = [eli.id, ancilla.id].join(",");
    expect(await readRetailCashDelivery(eli, dealId)).toBeNull();
    await expect(saveRetailCashTerms(eli, dealId, { revision: sold.revision, fields: { sellingPrice: "1" } })).rejects.toMatchObject({ status: 409 });
    const payment = { ...base, receiptMethod: "ZELLE", jacketRevision: signed.revision, draftRevision: sold.revision, jacketId: right.id, operationKey: randomUUID(), action: "DEAL_FINANCIAL", kind: "PAYMENT", amountCents: 500000, businessDate: moneyToday(), reference: "synthetic-" + id, evidence: "Synthetic reviewed receipt", reason: "Synthetic cash verification", confirmed: true };
    await expect(manageDealOperations(ancilla, payment)).rejects.toThrow(/manager/i);
    await expect(manageDealOperations(eli, { ...payment, jacketId: other.id })).rejects.toThrow(/packet/i);
    await expect(manageDealOperations(eli, { ...payment, receiptMethod: "UNKNOWN" })).rejects.toThrow();
    await expect(manageDealOperations(eli, { ...payment, confirmed: false })).rejects.toThrow(/verified/i);
    await manageDealOperations(eli, payment);
    await manageDealOperations(eli, payment);
    const receipts = await prisma.documentLibraryAuditEvent.findMany({ where: { subjectId: dealId, action: "DEAL_FINANCIAL_RECORDED" } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ actorUserId: eli.id, packetId: right.packetId, metadata: { reference: payment.reference, amountCents: payment.amountCents, receiptMethod: "ZELLE" } });

    const completion = await prisma.inventoryRetailCompletion.create({ data: { organizationId, inventoryUnitId: unit.id, locationId: loc, ownerUserId: eli.id, workflowVersion: "INV-RETAIL/1.0.0", policyVersion: "proof", targetAt: future, nextAction: "Request sale", availabilitySnapshot: {}, reservationSnapshot: { customerReference: "former-customer", dealReference: "former-sale", releasedAt: now.toISOString(), expiresAt: future.toISOString() }, saleAuthorizationSnapshot: {}, deliveryReadinessSnapshot: {}, deliverySnapshot: {}, unwindSnapshot: {}, reconciliationSnapshot: {}, exceptionSnapshot: {} } });
    await prisma.enterpriseAggregateVersion.create({ data: { organizationId, locationId: loc, subjectId: completion.id, subjectType: "INVENTORY_RETAIL_COMPLETION", domain: "RETAIL_COMPLETION", version: completion.version } });
    // This subcase exercises the persisted state machine on a seeded transition, independent of rollout configuration.
    const deps = { organizationId, enforceRollout: false, repository: createInventoryRetailCompletionRepository(prisma) };
    const request = { action: "REQUEST_SALE_AUTHORIZATION", expectedVersion: 1, idempotencyKey: randomUUID(), reason: "Request the synthetic sale", customerReference: customer.id, dealReference: dealId, exactPriceCents: 500000, expiresAt: future.toISOString(), paymentReference: receipts[0].id };
    await runRetailCompletionCommand(eli, completion.id, request, deps);
    await runRetailCompletionCommand(eli, completion.id, request, { ...deps, now: () => new Date(now.getTime() + 1000) });
    await expect(runRetailCompletionCommand(eli, completion.id, { ...request, idempotencyKey: randomUUID() }, deps)).rejects.toThrow(/version/i);
    const decision = { action: "AUTHORIZE_SALE", expectedVersion: 2, idempotencyKey: randomUUID(), reason: "Approve synthetic sale", exactPriceCents: 500000, approved: true };
    await expect(runRetailCompletionCommand(eli, completion.id, decision, deps)).rejects.toThrow(/cannot authorize/);
    await expect(runRetailCompletionCommand(ancilla, completion.id, decision, deps)).rejects.toThrow(/capability/i);
    const cancel = { action: "CANCEL_SALE_REQUEST", expectedVersion: 2, idempotencyKey: randomUUID(), reason: "Cancel synthetic request" };
    await runRetailCompletionCommand(eli, completion.id, cancel, deps);
    await runRetailCompletionCommand(eli, completion.id, cancel, { ...deps, now: () => new Date(now.getTime() + 2000) });
    const restored = await prisma.inventoryRetailCompletion.findUniqueOrThrow({ where: { id: completion.id } });
    expect(restored.stage).toBe("AVAILABLE_FOR_SALE");
    expect(restored.reservationSnapshot).toMatchObject({ dealReference: "former-sale", releasedAt: now.toISOString() });

    // A third stock fixture approver exercises the positive Inventory route separately
    // from the two-person pilot, whose stock-release capabilities were checked above.
    const staff = await prisma.user.findMany({ where: { isActive: true }, include });
    const releaseStaff = staff.map(toAuthenticatedUser).find(user => user.id !== eli.id && user.roles.includes("Inventory Manager"));
    if (!releaseStaff) throw new Error("Synthetic Inventory Manager fixture missing.");
    const unitKey = { organizationId, inventoryUnitId: unit.id };
    await prisma.inventoryFrontlineWorkflow.create({ data: {
      ...unitKey, locationId: loc, ownerUserId: eli.id, workflowVersion: "proof", policyVersion: "proof", targetAt: future, nextAction: "Issue sale",
      stage: "POST_RELEASE_VERIFICATION", operatingState: "COMPLETED", acquisitionSnapshot: {}, transportSnapshot: {}, receiptSnapshot: {},
      inspectionSnapshot: {}, reconSnapshot: {}, executionSnapshot: {}, qualitySnapshot: {}, titleSnapshot: {}, merchandisingSnapshot: {},
      releaseSnapshot: {}, exceptionSnapshot: {}, postReleaseSnapshot: { physicalAvailable: true, internalAvailable: true, digitalAvailable: true }
    } });
    await prisma.inventoryTitleReadiness.create({ data: { ...unitKey, version: 1, status: "READY", requiredDocuments: [], documentStatuses: [], evidenceObjectIds: [], externalDependencies: [], blockerReasons: [], ownerUserId: eli.id, evaluatedAt: now } });
    await prisma.inventoryMerchandisingPackage.create({ data: { ...unitKey, frontlineReady: true, priceCents: 500000 } });
    await prisma.inventoryRetailCompletion.update({ where: { id: completion.id }, data: { availabilitySnapshot: { merchandisingPackageVersion: 1, titleReadinessVersion: 1 } } });
    await runRetailCompletionCommand(eli, completion.id, { ...request, expectedVersion: 3, idempotencyKey: randomUUID() }, deps);
    await expect(runRetailCompletionCommand(releaseStaff, completion.id, { ...decision, expectedVersion: 4, exactPriceCents: 1 }, deps)).rejects.toThrow(/price/i);
    await runRetailCompletionCommand(releaseStaff, completion.id, { ...decision, expectedVersion: 4 }, deps);
    const readiness = { action: "RECORD_DELIVERY_READINESS", expectedVersion: 5, idempotencyKey: randomUUID(), reason: "Document review", mileage: 50000, keysAndAccessoriesComplete: true, custodyVerified: true, locationVerified: true, conditionAccepted: true, customerPromiseConfirmed: true, paymentReference: receipts[0].id, evidenceObjectIds: ["SYN-checklist"] };
    await runRetailCompletionCommand(eli, completion.id, readiness, deps);
    const held = await prisma.inventoryRetailCompletion.findUniqueOrThrow({ where: { id: completion.id } });
    expect(held.stage).toBe("DELIVERY_HOLD");
    const delivery = { action: "COMPLETE_DELIVERY", expectedVersion: 6, idempotencyKey: randomUUID(), reason: "Observed synthetic handoff", occurredAt: now.toISOString(), locationReference: loc, recipientReference: customer.id, evidenceObjectIds: ["SYN-custody"] };
    await expect(runRetailCompletionCommand(eli, completion.id, delivery, deps)).rejects.toThrow(/not valid/i);
    await runRetailCompletionCommand(eli, completion.id, { ...readiness, documentsComplete: true, expectedVersion: 6, idempotencyKey: randomUUID() }, deps);
    await expect(runRetailCompletionCommand(ancilla, completion.id, { ...delivery, expectedVersion: 7 }, deps)).rejects.toThrow(/capability/i);
    await runRetailCompletionCommand(eli, completion.id, { ...delivery, expectedVersion: 7 }, deps);
    await runRetailCompletionCommand(eli, completion.id, { ...delivery, expectedVersion: 7 }, deps);
    expect(await prisma.inventoryRetailCompletionEvent.count({ where: { completionId: completion.id, commandType: "COMPLETE_DELIVERY" } })).toBe(1);
    process.env.RETAIL_DMS_USER_IDS = [eli.id, ancilla.id].join(",");
    expect(await readRetailCashDelivery(eli, dealId)).toEqual({ occurredAt: delivery.occurredAt, actorName: eli.name, unwind: null });
    const competing = await prisma.dealDeskDraft.create({ data: { ...common, id: "other-" + id, ownerUserId: eli.id, snapshot: {} } });
    await prisma.dealWorkflowContext.create({ data: { id: "other-" + id, organizationId, draftId: competing.id, customerId: customer.id, vehicleId: vehicle.id, inventoryUnitId: unit.id, createdByUserId: eli.id } });
    expect(await readRetailCashDelivery(eli, competing.id)).toBeNull();
    if (!originalShared) delete process.env.RETAIL_DMS_SHARED_CASH_TERMS;
    else process.env.RETAIL_DMS_SHARED_CASH_TERMS = originalShared;
  }, 60000);
});
