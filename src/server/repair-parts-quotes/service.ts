import { Prisma } from "@prisma/client";
import { runCompactPartsEntry, type CompactPartsEntryInput, type CompactPartsEntryModel } from "@/lib/compact-parts-entry";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { executeAggregateMutation, toJson } from "@/server/enterprise-command/aggregate-mutation";
import { normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { createPart, createRepairPartDemand } from "@/server/parts-ledger/service";
import { executeServiceClosePartsCommand } from "@/server/service-close-parts/service";
import { PartsQuoteError, quotePurchaseNumber, quotePurchaseState, readPartsQuote, readQuotePurchaseDate, readQuoteCheckoutMetadata, readQuoteDemandId, validateQuoteNeed, writeQuoteCheckoutMetadata, readCorrectionReason, readCorrectionKey } from "./domain";

import { canRecordPartsExpense } from "@/server/money-resources/parts-expense";

const organizationId = INITIAL_ORGANIZATION.id;


export async function accessPartsQuoteOrder(actor: AuthenticatedUser | null, repairOrderId: string, write = false) {
  if (!actor) throw new PartsQuoteError("Sign in to open parts quotes.", 401);
  const foundation = createEnterpriseCommandRepository();
  const grants = await foundation.listCapabilityGrants(actor.id, organizationId);
  const can = (capability: VehicleCapability, locationId: string | null) => evaluateVehicleCapability({ actor, capability, grants, locationId }).allowed;
  if (!can("PARTS_VIEW", null) || !can("REPAIR_ORDER_VIEW", null)) throw new PartsQuoteError("Your role cannot view parts quotes.", 403);
  const order = await prisma.repairOrder.findFirst({
    where: { id: repairOrderId, organizationId },
    select: { id: true, locationId: true, closedAt: true, stage: true, releaseAuthorization: { select: { id: true } }, repairOrderNumber: true, vehicle: { select: { year: true, make: true, model: true, vin: true, stockNumber: true } } },
  });
  if (!order || !can("PARTS_VIEW", order.locationId) || !can("REPAIR_ORDER_VIEW", order.locationId)) throw new PartsQuoteError("This repair order is unavailable for your role or location.", 404);
  const isOpen = !order.closedAt && !["CLOSED", "CANCELLED", "HANDOFF"].includes(order.stage) && !order.releaseAuthorization;
  const canWrite = isOpen && can("PARTS_MANAGE", order.locationId);
  if (write && !canWrite) throw new PartsQuoteError(!isOpen ? "This repair order is closed or authorized for release." : "Your role cannot save or check out parts quotes at this location.", 403);
  return { actor, order, canWrite };
}

const purchaseWhere = (repairOrderId: string): Prisma.PartPurchaseOrderWhereInput => ({ organizationId, requisition: { demand: { repairOrderId } } });

export async function getRepairPartsQuotes(actor: AuthenticatedUser | null, repairOrderId: string) {
  const { order, canWrite } = await accessPartsQuoteOrder(actor, repairOrderId);
  const [quotes, needs] = await Promise.all([
    prisma.repairPartQuote.findMany({ where: { repairOrderId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    prisma.repairPartDemand.findMany({ where: { organizationId, repairOrderId, status: { in: ["OPEN", "PARTIALLY_RESERVED", "CANCELLED"] } },
      select: { id: true, status: true, quantityRequired: true, quantityReserved: true, notes: true, version: true, part: { select: { description: true, partNumber: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
  ]);
  const orders = quotes.length ? await prisma.partPurchaseOrder.findMany({
    where: { ...purchaseWhere(repairOrderId), purchaseOrderNumber: { in: quotes.map(quote => quotePurchaseNumber(quote.id)) } },
    select: { id: true, purchaseOrderNumber: true, status: true, issuedAt: true, moneyEntries: { where: { kind: "EXPENSE", approvalStatus: { not: "SUPERSEDED" } }, select: { id: true }, take: 1 } },
  }) : [];
  const purchases = new Map(orders.map(purchase => [purchase.purchaseOrderNumber, purchase]));
  return {
    order, canWrite, needs: needs.map(need => ({ id: need.id, part: need.part.description, partNumber: need.part.partNumber,
      quantity: need.quantityRequired, remaining: Math.max(0, need.quantityRequired - need.quantityReserved), status: need.status, note: need.notes, version: need.version })), quotes: quotes.map(quote => {
      const metadata = readQuoteCheckoutMetadata(quote.checkoutProgress);
      const purchase = purchases.get(quotePurchaseNumber(quote.id));
      return {
        expensePurchaseId: purchase && (purchase.moneyEntries?.length || canRecordPartsExpense(purchase.status, purchase.issuedAt)) ? purchase.id : undefined,
        expenseRecorded: !!purchase?.moneyEntries?.length,
        id: quote.id, part: quote.part, partNumber: quote.partNumber, supplier: quote.supplier, supplierPhone: quote.supplierPhone,
        supplierContact: quote.supplierContact, supplierLink: quote.supplierLink, quantity: quote.quantity,
        unitPriceCents: quote.unitPriceCents, reference: quote.reference, createdAt: quote.createdAt.toISOString(),
        demandId: metadata.demandId, state: metadata.correction ? metadata.correction.status === "WITHDRAWN" ? "Withdrawn" : "Superseded" : quotePurchaseState(purchase?.status, Boolean(metadata.progress)), correction: metadata.correction, supersedesQuoteId: metadata.supersedesQuoteId,
      };
    }),
  };
}

export async function saveRepairPartsQuote(actor: AuthenticatedUser | null, repairOrderId: string, raw: Record<string, unknown>) {
  const context = await accessPartsQuoteOrder(actor, repairOrderId, true);
  const data = readPartsQuote(raw);
  const demandId = readQuoteDemandId(raw.demandId);
  const existingWhere = { id: data.id, repairOrderId, createdByUserId: context.actor.id };
  const assertSame = (existing: Awaited<ReturnType<typeof prisma.repairPartQuote.findFirst>>) => {
    if (!existing || Object.entries(data).some(([key, value]) => existing[key as keyof typeof data] !== value) || readQuoteCheckoutMetadata(existing.checkoutProgress).demandId !== demandId) {
      throw new PartsQuoteError("This quote request was already used. Reload the workbook and review the saved quotes.", 409);
    }
  };
  return prisma.$transaction(async tx => {
    const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${"parts-quote:" + repairOrderId}, 0)) AS acquired`;
    if (!lock?.acquired) throw new PartsQuoteError("Another parts quote operation is running. Try again.", 409);
    if (!await tx.repairOrder.findFirst({ where: { id: repairOrderId, organizationId, locationId: context.order.locationId, closedAt: null, stage: { notIn: ["CLOSED", "CANCELLED", "HANDOFF"] }, releaseAuthorization: null }, select: { id: true } })) throw new PartsQuoteError("This repair order is no longer open.", 409);
    if (demandId) {
      const existing = await tx.repairPartQuote.findFirst({ where: existingWhere });
      if (existing) { assertSame(existing); return; }
      const need = await tx.repairPartDemand.findFirst({ where: { id: demandId, repairOrderId, organizationId }, select: { status: true, quantityReserved: true, quantityRequired: true, part: { select: { description: true, status: true } } } });
      validateQuoteNeed(need && { status: need.status, quantityRemaining: need.quantityRequired - need.quantityReserved, part: need.part.description, partStatus: need.part.status }, data);
    }
    const { count } = await tx.repairPartQuote.createMany({ data: { ...data, repairOrderId, createdByUserId: context.actor.id, ...(demandId ? { checkoutProgress: writeQuoteCheckoutMetadata(demandId, null) as Prisma.InputJsonValue } : {}) }, skipDuplicates: true });
    if (!count) {
      assertSame(await tx.repairPartQuote.findFirst({ where: existingWhere }));
    }
  });
}

function resultObject(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("The saved parts result could not be read.");
  return result as Record<string, unknown>;
}

type RepairPartOrder = Awaited<ReturnType<typeof accessPartsQuoteOrder>>["order"];

async function checkoutModel(order: RepairPartOrder): Promise<CompactPartsEntryModel> {
  const [catalog, vendors, demands, requisitions, purchaseOrders, jobs] = await Promise.all([
    prisma.part.findMany({ where: { organizationId, status: "ACTIVE" }, select: { id: true, partNumber: true, description: true, status: true } }),
    prisma.partVendor.findMany({ where: { organizationId, status: "ACTIVE" }, select: { id: true, name: true, status: true } }),
    prisma.repairPartDemand.findMany({ where: { organizationId, repairOrderId: order.id }, select: { id: true, repairOrderId: true, repairJobId: true, partId: true, quantityRequired: true, quantityReserved: true, status: true } }),
    prisma.partRequisition.findMany({ where: { organizationId, demand: { repairOrderId: order.id } }, select: { id: true, demandId: true, status: true } }),
    prisma.partPurchaseOrder.findMany({ where: purchaseWhere(order.id), select: { id: true, locationId: true, status: true, lines: true } }),
    prisma.repairJob.findMany({ where: { repairOrderId: order.id, status: { notIn: ["CANCELLED", "QC_PASSED"] } }, select: { id: true }, take: 2 }),
  ]);
  return {
    repairOrders: [{ id: order.id, locationId: order.locationId, closedAt: order.closedAt?.toISOString() }],
    catalog, vendors, demands, requisitions, stockLocations: [], receipts: [],
    purchaseOrders: purchaseOrders.map(({ lines, ...purchase }) => ({
      ...purchase, repairOrderId: order.id, lines: Array.isArray(lines) ? lines.flatMap(line => {
        if (!line || typeof line !== "object" || Array.isArray(line)) return [];
        const { partId, quantity, unitCostCents } = line;
        return typeof partId === "string" && typeof quantity === "number" && typeof unitCostCents === "number" ? [{ partId, quantity, unitCostCents }] : [];
      }) : [],
    })),
    repairJobs: jobs.map(job => ({ ...job, repairOrderId: order.id, status: "ACTIVE" })),
  };
}

export async function checkoutRepairPartsQuote(actor: AuthenticatedUser | null, repairOrderId: string, quoteId: string, purchasedOn: unknown) {
  // Serialize quote checkouts on this repair order. Procurement commands and
  // checkpoints commit separately, so a closed tab cannot erase progress.
  return prisma.$transaction(async lock => {
    const [row] = await lock.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${"parts-quote:" + repairOrderId}, 0)) AS acquired`;
    if (!row?.acquired) throw new PartsQuoteError("A checkout is already running for this repair. Wait a moment and try again.", 409);
    const { order, actor: user } = await accessPartsQuoteOrder(actor, repairOrderId, true);
    const quote = await prisma.repairPartQuote.findFirst({ where: { id: quoteId, repairOrderId } });
    if (!quote) throw new PartsQuoteError("This quote is not on the selected repair order.", 404);
    const recorded = await prisma.partPurchaseOrder.findFirst({
      where: { ...purchaseWhere(repairOrderId), purchaseOrderNumber: quotePurchaseNumber(quote.id) }, select: { status: true },
    });
    if (recorded) return { message: quotePurchaseState(recorded.status, false) + ". View the existing order in Parts Operations." };

    const metadata = readQuoteCheckoutMetadata(quote.checkoutProgress);
    const { demandId, progress } = metadata;
    if (metadata.correction) throw new PartsQuoteError("This quote has been withdrawn or replaced. Select its active revision.", 409);
    const model = await checkoutModel(order);
    const need = demandId ? model.demands?.find(item => item.id === demandId) : undefined;
    if (demandId && !progress) {
      const part = model.catalog.find(item => item.id === need?.partId);
      validateQuoteNeed(need && part ? { status: need.status, quantityRemaining: need.quantityRequired - need.quantityReserved, part: part.description ?? "", partStatus: part.status ?? "" } : null, quote);
    }
    // Match the regular Parts Operations entry. Resuming never changes the
    // supplier, price, part, or purchase date from the original submission.
    const input: CompactPartsEntryInput = progress?.input ?? {
      mode: "PURCHASED", repairOrderId, locationId: order.locationId, description: quote.part,
      quantity: quote.quantity, partNumber: quote.partNumber ?? undefined, vendorName: quote.supplier,
      unitPriceCents: quote.unitPriceCents, purchasedAt: readQuotePurchaseDate(purchasedOn),
      ...(demandId && need ? { partId: need.partId, demandId, repairJobId: need.repairJobId ?? undefined } : { repairJobId: model.repairJobs?.length === 1 ? model.repairJobs[0].id : undefined }),
      note: `Record a staff-confirmed purchase from quote ${quote.id}.`,
    };

    const result = await runCompactPartsEntry(input, model, {
      progress: progress ?? { input, submissionId: quote.id, startedAt: new Date().toISOString(), steps: {} },
      onProgress: async checkpoint => {
        if (progress || Object.keys(checkpoint.steps).length) {
          await prisma.repairPartQuote.update({ where: { id: quote.id }, data: { checkoutProgress: writeQuoteCheckoutMetadata(demandId, checkpoint, metadata) as unknown as Prisma.InputJsonValue } });
        }
      },
      request: async (path, body) => {
        const part = path === "/api/parts";
        const demand = path === `/api/repair-orders/${encodeURIComponent(repairOrderId)}/parts`;
        if (!part && !demand && path !== "/api/service-close-parts") throw new Error("Unsupported quote checkout operation.");
        const commandType = part ? "CREATE_PART" : demand ? "CREATE_REPAIR_PART_DEMAND" : String(body.action);
        // If a command committed but the checkpoint did not, recover only this
        // quote's own receipt even when a different authorized staffer resumes.
        const receipt = await prisma.enterpriseCommandLedger.findFirst({
          where: { organizationId, domain: "PARTS_OPERATIONS", commandType, idempotencyKey: String(body.idempotencyKey), status: "SUCCEEDED" },
          select: { resultSnapshot: true },
        });
        if (receipt) return { result: resultObject(receipt.resultSnapshot) };
        const policy = { enforceRollout: false };
        const response = part ? await createPart(user, body, policy)
          : demand ? await createRepairPartDemand(user, repairOrderId, body, policy)
            : await executeServiceClosePartsCommand(user, body, policy);
        return { result: resultObject(response.result) };
      },
    });

    if (result.status === "BLOCKED" || result.status === "RETRY") {
      throw new PartsQuoteError(`${result.message} ${result.nextAction}`, 409);
    }
    return { message: result.message };
  }, { timeout: 45_000 });
}

/** Revise or withdraw uncommitted quotes, keeping the original supplier evidence and audit trail. */
export async function correctRepairPartsQuote(actor: AuthenticatedUser | null, repairOrderId: string, quoteId: string, raw: Record<string, unknown>) {
  const { actor: user, order } = await accessPartsQuoteOrder(actor, repairOrderId, true);
  const action = raw.mode === "withdraw" ? "WITHDRAW_REPAIR_PART_QUOTE" : raw.mode === "revise" ? "REVISE_REPAIR_PART_QUOTE" : null;
  if (!action) throw new PartsQuoteError("Choose edit or withdraw.");
  const reason = readCorrectionReason(raw.reason), idempotencyKey = readCorrectionKey(raw.idempotencyKey);
  const replacement = action === "REVISE_REPAIR_PART_QUOTE" && raw.quote && typeof raw.quote === "object" && !Array.isArray(raw.quote) ? readPartsQuote(raw.quote as Record<string, unknown>) : null;
  if (action === "REVISE_REPAIR_PART_QUOTE" && (!replacement || replacement.id === quoteId)) throw new PartsQuoteError("Enter a new quote revision.");
  const prior = await prisma.enterpriseCommandLedger.findFirst({ where: { organizationId, domain: "PARTS_OPERATIONS", commandType: action, idempotencyKey }, select: { expectedVersion: true } });
  const aggregate = await prisma.enterpriseAggregateVersion.findFirst({ where: { organizationId, domain: "PARTS_OPERATIONS", subjectType: "REPAIR_PART_QUOTE", subjectId: quoteId }, select: { version: true } });
  const command = normalizeEnterpriseCommand({ organizationId, domain: "PARTS_OPERATIONS", actorUserId: user.id, locationId: order.locationId, commandType: action, expectedVersion: prior?.expectedVersion ?? aggregate?.version ?? 0, idempotencyKey, reason, subjectId: quoteId, subjectType: "REPAIR_PART_QUOTE", payload: { repairOrderId, replacement } });
  return executeAggregateMutation(prisma, command, "vehicle-operations.parts", async tx => {
    const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${"parts-quote:" + repairOrderId}, 0)) AS acquired`;
    if (!lock?.acquired) throw new PartsQuoteError("A checkout is already running for this repair. Wait a moment and try again.", 409);
    const activeOrder = await tx.repairOrder.findFirst({ where: { id: repairOrderId, organizationId, locationId: order.locationId, closedAt: null, stage: { notIn: ["CLOSED", "CANCELLED", "HANDOFF"] }, releaseAuthorization: null }, select: { id: true } });
    const quote = await tx.repairPartQuote.findFirst({ where: { id: quoteId, repairOrderId } });
    if (!activeOrder || !quote) throw new PartsQuoteError("This quote is no longer on an open repair order.", 409);
    const metadata = readQuoteCheckoutMetadata(quote.checkoutProgress);
    if (metadata.correction) throw new PartsQuoteError("This quote already has a correction. Reload and select the active quote.", 409);
    const [purchase, checkpoint] = await Promise.all([
      tx.partPurchaseOrder.findFirst({ where: { ...purchaseWhere(repairOrderId), purchaseOrderNumber: quotePurchaseNumber(quoteId) }, select: { id: true } }),
      tx.enterpriseCommandLedger.findFirst({ where: { organizationId, domain: "PARTS_OPERATIONS", idempotencyKey: { startsWith: `compact-parts:${quoteId}:` }, status: "SUCCEEDED" }, select: { id: true } }),
    ]);
    if (purchase || checkpoint || metadata.progress) throw new PartsQuoteError("Checkout has started. Resume it or reconcile its purchase in Parts Operations before changing the quote.", 409);
    if (replacement) {
      if (metadata.demandId) {
        const need = await tx.repairPartDemand.findFirst({ where: { id: metadata.demandId, repairOrderId, organizationId }, select: { status: true, quantityRequired: true, quantityReserved: true, part: { select: { description: true, status: true } } } });
        validateQuoteNeed(need && { status: need.status, quantityRemaining: need.quantityRequired - need.quantityReserved, part: need.part.description, partStatus: need.part.status }, replacement);
      }
      if (await tx.repairPartQuote.findUnique({ where: { id: replacement.id }, select: { id: true } })) throw new PartsQuoteError("This replacement identifier is already used. Reload before trying again.", 409);
      await tx.repairPartQuote.create({ data: { ...replacement, repairOrderId, createdByUserId: user.id, checkoutProgress: toJson(writeQuoteCheckoutMetadata(metadata.demandId, null, { ...metadata, supersedesQuoteId: quote.id })) } });
    }
    const correction = { status: replacement ? "SUPERSEDED" as const : "WITHDRAWN" as const, reason, actorUserId: user.id, occurredAt: new Date().toISOString(), replacementQuoteId: replacement?.id ?? null };
    await tx.repairPartQuote.update({ where: { id: quote.id }, data: { checkoutProgress: toJson(writeQuoteCheckoutMetadata(metadata.demandId, null, { ...metadata, correction })) } });
    return { previous: quote, result: { quoteId, repairOrderId, ...correction, replacement } };
  });
}
