import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { repairOrderAttachmentSubject } from "@/lib/repair-order-attachments";
import { readRepairInvoiceReview, repairInvoiceIdentityText } from "@/lib/repair-parts-invoice";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { readStructuredDocument } from "@/server/document-library/read-document";
import { executeAggregateMutation, type AggregateTx } from "@/server/enterprise-command/aggregate-mutation";
import { hashEnterpriseCommand, normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { createEnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { evaluateVehicleCapability, type VehicleCapability } from "@/server/enterprise-command/vehicle-capabilities";
import { createPartsLedgerRepository } from "@/server/parts-ledger/repository";
import { createServiceClosePartsRepository } from "@/server/service-close-parts/repository";
import { downloadVehicleEvidence, getRepairOrderAttachments, uploadRepairOrderAttachment } from "@/server/vehicle-360/service";

const domain = "PARTS_OPERATIONS";
const commandType = "IMPORT_REPAIR_PARTS_INVOICE";
const topic = "vehicle-operations.parts";
const organizationId = INITIAL_ORGANIZATION.id;

export class RepairPartsInvoiceError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function canViewRepairPartsInvoice(can: (capability: VehicleCapability, location: string | null) => boolean, locationId: string) {
  return can("PARTS_VIEW", null) && can("REPAIR_ORDER_VIEW", null) &&
    can("PARTS_VIEW", locationId) && can("REPAIR_ORDER_VIEW", locationId) && can("VEHICLE_EVIDENCE_VIEW", locationId);
}

async function access(actor: AuthenticatedUser | null, repairOrderId: string, write = false) {
  if (!actor) throw new RepairPartsInvoiceError("Sign in to open parts invoices.", 401);
  const [order, grants] = await Promise.all([
    prisma.repairOrder.findFirst({ where: { id: repairOrderId, organizationId }, select: { id: true, vehicleId: true, locationId: true, organizationId: true, repairOrderNumber: true, closedAt: true, vehicle: { select: { vin: true } } } }),
    createEnterpriseCommandRepository().listCapabilityGrants(actor.id, organizationId),
  ]);
  const can = (capability: VehicleCapability, locationId: string | null) => evaluateVehicleCapability({ actor, capability, grants, locationId }).allowed;
  if (!order || !canViewRepairPartsInvoice(can, order.locationId)) throw new RepairPartsInvoiceError("This repair order is unavailable for your role or location.", 404);
  const canWrite = !order.closedAt && can("PARTS_MANAGE", order.locationId);
  if (write && !canWrite) throw new RepairPartsInvoiceError(order.closedAt ? "This repair order is closed." : "Your role can view invoices but cannot record parts purchases at this location.", 403);
  return { actor, order, canWrite };
}

type Order = Awaited<ReturnType<typeof access>>["order"];
const savedWhere = { organizationId, domain, commandType, status: "SUCCEEDED" } as const;
export type SavedPartsInvoice = {
  repairOrderId: string; evidenceId: string; vendor: string; reference: string; date: string;
  partsTotalCents: number; taxCents: number | null; invoiceTotalCents: number | null;
  lines: { description: string; partNumber: string; quantity: number; unitCostCents: number; amountCents: number }[];
  purchases: { id: string; number: string; status: string }[];
};

export async function getRepairPartsInvoice(actor: AuthenticatedUser, repairOrderId: string) {
  const { order, canWrite } = await access(actor, repairOrderId);
  const [attachments, imports] = await Promise.all([
    getRepairOrderAttachments(actor, order, true),
    prisma.enterpriseCommandLedger.findMany({ where: { ...savedWhere, subjectType: "REPAIR_PARTS_INVOICE", resultSnapshot: { path: ["repairOrderId"], equals: order.id } }, orderBy: { createdAt: "desc" }, take: 30, select: { resultSnapshot: true } }),
  ]);
  return { canWrite, canUpload: canWrite && attachments.canUpload, attachments: attachments.items, imports: imports.map(entry => entry.resultSnapshot as unknown as SavedPartsInvoice) };
}

function source(db: Pick<AggregateTx, "vehicleEvidenceObject">, order: Order, id: string) {
  return db.vehicleEvidenceObject.findFirst({
    where: { id, organizationId, status: "AVAILABLE", malwareStatus: "CLEAN", accessLevel: "INTERNAL",
      links: { some: { organizationId, subjectType: repairOrderAttachmentSubject, subjectId: order.id, vehicleId: order.vehicleId } } },
    select: { id: true, checksumSha256: true },
  });
}

export async function attachPartsInvoice(actor: AuthenticatedUser | null, repairOrderId: string, form: FormData) {
  const scope = await access(actor, repairOrderId, true);
  const result = await uploadRepairOrderAttachment(scope.actor, scope.order.id, form);
  return { id: result.evidence.id, fileName: result.evidence.fileName, status: result.evidence.status };
}

export async function getAttachedPartsInvoiceOriginal(actor: AuthenticatedUser | null, repairOrderId: string, id: string) {
  const scope = await access(actor, repairOrderId);
  if (!await source(prisma, scope.order, id)) throw new RepairPartsInvoiceError("Choose an available attachment from this repair order.", 404);
  return downloadVehicleEvidence(scope.actor, id);
}

export async function readAttachedPartsInvoice(actor: AuthenticatedUser | null, repairOrderId: string, id: string) {
  const scope = await access(actor, repairOrderId, true);
  const original = await getAttachedPartsInvoiceOriginal(scope.actor, repairOrderId, id);
  const reading = await readStructuredDocument("PARTS", new File([new Uint8Array(original.content)], original.fileName, { type: original.contentType }));
  const detectedVin = reading.fields.find(field => field.key === "vin")?.value;
  if (detectedVin && scope.order.vehicle.vin && detectedVin !== scope.order.vehicle.vin.toUpperCase()) {
    reading.warnings.unshift("The VIN read from this document differs from this repair order. Check that you attached the correct document before continuing.");
  }
  return reading;
}

function record(result: unknown) {
  if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string") throw new Error("A parts record could not be confirmed.");
  return result as { id: string; status?: string; purchaseOrderNumber?: string; reused?: boolean };
}

export async function saveRepairPartsInvoice(actor: AuthenticatedUser | null, repairOrderId: string, raw: unknown) {
  const scope = await access(actor, repairOrderId, true);
  const { order, actor: user } = scope;
  const review = readRepairInvoiceReview(raw);
  const reason = "Record an existing vendor purchase from a staff-reviewed repair order invoice.";
  const command = (type: string, subjectType: string, subjectId: string, key: string, payload: Record<string, unknown>, expectedVersion = 0) =>
    normalizeEnterpriseCommand({ actorUserId: user.id, organizationId, locationId: order.locationId, domain, commandType: type, subjectType, subjectId, idempotencyKey: key, expectedVersion, payload, reason });

  // Keep the source attachment even if validation or purchasing rules reject the import.
  // All procurement rows, readiness updates and audit events commit or roll back together.
  const save = () => prisma.$transaction(async tx => {
    const current = await tx.repairOrder.findFirst({ where: { id: order.id, organizationId, locationId: order.locationId, vehicleId: order.vehicleId, closedAt: null }, select: { id: true } });
    if (!current) throw new RepairPartsInvoiceError("This repair order closed or changed locations. Reopen it before continuing.", 409);
    const original = await source(tx, order, review.evidenceId);
    if (!original) throw new RepairPartsInvoiceError("The original must be an available attachment on this repair order.", 404);
    const invoiceKey = review.reference ? hashEnterpriseCommand([repairInvoiceIdentityText(review.vendor), repairInvoiceIdentityText(review.reference)]) : null;
    const hash = original.checksumSha256;
    const existing = await tx.enterpriseCommandLedger.findFirst({
      where: { ...savedWhere, OR: [
        { idempotencyKey: hash },
        ...(invoiceKey ? [{ resultSnapshot: { path: ["invoiceKey"], equals: invoiceKey } }] : []),
      ] },
      select: { resultSnapshot: true, idempotencyKey: true },
    });
    if (existing) {
      const saved = existing.resultSnapshot as unknown as SavedPartsInvoice;
      if (saved.repairOrderId !== order.id) throw new RepairPartsInvoiceError("This invoice was already recorded on another repair order. No parts were added.", 409);
      if (existing.idempotencyKey !== hash) throw new RepairPartsInvoiceError("This vendor and invoice number are already recorded on this repair order. Open the saved import below.", 409);
      return { duplicate: true, saved };
    }
    if (review.purchaseOrder && await tx.partPurchaseOrder.findFirst({ where: { organizationId, purchaseOrderNumber: { equals: review.purchaseOrder, mode: "insensitive" }, status: { not: "CANCELLED" } }, select: { id: true } })) {
      throw new RepairPartsInvoiceError("This document references an existing purchase order. The original is attached. Open Parts Operations to review that order instead of adding it again.", 409);
    }

    const imported = await executeAggregateMutation(tx, command(commandType, "REPAIR_PARTS_INVOICE", hash, hash, { ...review, checksum: hash, repairOrderId: order.id }), topic, async () => {
      const parts = createPartsLedgerRepository(tx);
      const purchasing = createServiceClosePartsRepository(tx);
      const when = new Date(review.date + "T00:00:00Z");
      const terms = "Not recorded; verify with vendor.";
      const vendor = record((await purchasing.createVendor(command("CREATE_VENDOR", "PART_VENDOR", randomUUID(), `${hash}:vendor`, { name: review.vendor }), {
        code: `INV-${hashEnterpriseCommand(repairInvoiceIdentityText(review.vendor)).slice(0, 18)}`, name: review.vendor, createdByUserId: user.id,
        paymentTerms: terms, defaultWarranty: terms, defaultReturnTerms: terms, reliabilityBasisPoints: 0,
      })).result);
      if (vendor.status !== "ACTIVE") throw new RepairPartsInvoiceError("This vendor is not active in Parts Operations.", 409);
      const purchases = [];
      for (const [index, line] of review.lines.entries()) {
        const key = `${hash}:${index + 1}`;
        const partNumber = line.partNumber;
        const part = record((await parts.createPart(command("CREATE_PART", "PART", randomUUID(), `${key}:part`, { partNumber, description: line.description }), {
          partNumber, description: line.description, standardCostCents: line.unitCostCents, unitOfMeasure: "EACH", manufacturerCode: null, categoryCode: null,
        })).result);
        if (await tx.partPurchaseOrder.findFirst({
          where: { organizationId, status: { not: "CANCELLED" }, requisition: { demand: { repairOrderId: order.id, partId: part.id } } },
          select: { id: true },
        })) throw new RepairPartsInvoiceError(`A purchase is already recorded for ${partNumber} on this repair order. Review it in Parts Operations before importing this line.`, 409);
        const demand = record((await parts.createDemand(command("CREATE_REPAIR_PART_DEMAND", "REPAIR_ORDER_PARTS", order.id, `${key}:demand`, { partId: part.id, quantity: line.quantity }, await parts.getPartsVersion(organizationId, order.id)), {
          partId: part.id, quantityRequired: line.quantity, actorUserId: user.id, requiredAt: when, notes: reason, repairJobReference: null, substitutionAllowed: false,
        })).result);
        if (demand.reused) {
          const currentDemand = await tx.repairPartDemand.findUniqueOrThrow({ where: { id: demand.id }, select: { quantityRequired: true, quantityReserved: true, _count: { select: { requisitions: true } } } });
          if (currentDemand.quantityRequired !== line.quantity || currentDemand.quantityReserved || currentDemand._count.requisitions) throw new RepairPartsInvoiceError(`A saved need or purchase already exists for ${partNumber}. Review it in Parts Operations before importing this line.`, 409);
        }
        const offer = record((await purchasing.createOffer(command("CREATE_VENDOR_OFFER", "PART_VENDOR_OFFER", randomUUID(), `${key}:offer`, { partId: part.id, vendorId: vendor.id, unitCostCents: line.unitCostCents }), {
          partId: part.id, vendorId: vendor.id, vendorPartNumber: partNumber, availableQuantity: line.quantity, unitCostCents: line.unitCostCents,
          effectiveFrom: when, effectiveTo: new Date(), estimatedArrivalAt: null, returnTerms: terms, warrantyTerms: terms,
        })).result);
        const requisition = record((await purchasing.createRequisition(command("CREATE_REQUISITION", "PART_REQUISITION", randomUUID(), `${key}:requisition`, { demandId: demand.id, quantity: line.quantity }), {
          createdByUserId: user.id, demandId: demand.id, quantity: line.quantity, requiredAt: when, reason,
        })).result);
        await purchasing.selectOffer(command("SELECT_REQUISITION_OFFER", "PART_REQUISITION", requisition.id, `${key}:selection`, { offerId: offer.id }, 1), requisition.id, { offerId: offer.id });
        const number = `INV-${hash.slice(0, 18)}-${index + 1}`;
        const lines = [{ partId: part.id, quantity: line.quantity, unitCostCents: line.unitCostCents }];
        const purchase = record((await purchasing.createPurchaseOrder(command("CREATE_PURCHASE_ORDER", "PART_PURCHASE_ORDER", randomUUID(), `${key}:purchase`, { lines, purchaseOrderNumber: number, requisitionId: requisition.id, vendorId: vendor.id }), {
          createdByUserId: user.id, duplicateOverrideReason: null, locationId: order.locationId, lines, purchaseOrderNumber: number,
          reason: `${reason} Invoice: ${review.reference || "not supplied"}. Document date: ${review.date}.`, requisitionId: requisition.id, vendorId: vendor.id,
        })).result);
        purchases.push({ id: purchase.id, number, status: purchase.status! });
      }
      return { result: { ...review, repairOrderId: order.id, invoiceKey, purchases } };
    });
    return { duplicate: imported.duplicate, saved: imported.result as SavedPartsInvoice };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 45_000 });

  for (let attempt = 0;; attempt++) {
    try { return await save(); }
    catch (error) {
      if (attempt < 2 && error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P2002"].includes(error.code)) continue;
      throw error;
    }
  }
}
