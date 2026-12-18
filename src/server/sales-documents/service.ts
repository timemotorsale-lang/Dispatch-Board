import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { Prisma } from "@prisma/client";
import { isDealCorrectionPending } from "@/lib/saved-deal-status";
import { PDFDocument } from "pdf-lib";
import { zipSync, strToU8 } from "fflate";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { canOpenDocumentLibrary, resolveDocumentLibraryPermission } from "@/server/document-library/permission-policy";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { SALES_DOCUMENT_PATHWAYS, isSalesDocumentPathway, salesDocumentRequirements, normalizeSalesDocumentType, type PacketPhase, type SalesDocumentRequirement } from "@/lib/sales-document-pathways";
import { LIMITED_POA_ID, SECURE_POA_ID, PAPERWORK_WORK_STATUSES, currentSalesDocumentRequirements, type PaperworkWorkStatus } from "@/lib/sales-document-pathways";
import type { UnifiedCrmContractPacketInput, UnifiedCrmContractPacketResult } from "@/server/unified-crm/contract-packet-contract";
import { closingChecklist, currentRepairInvoice, SalesDocumentsError, type JacketDocument } from "./domain";
import { closingReviewSummary, suggestedClosingPathway, type ClosingReview } from "@/lib/deal-closing";
import { prepareClosingReview } from "./closing-review";
import { MAX_SALES_SCAN_PAGES } from "@/features/mobile-capture/document-pdf";
import { assessSalesDocument, isExcludedSalesDocument } from "@/lib/sales-document-audit";
import { dealOrganization } from "@/server/deal-continuity/identities";
import { canManageAssignments } from "@/server/policies/access";
import { resolveSoldPaperworkPacket } from "./sold-paperwork-packet";
import { dealGroup } from "@/lib/deal-dashboard";
import { isRentalPathway } from "@/lib/rental-operations";

const include = {
  packet: { include: { documents: { include: { document: { include: { versions: true } } } }, auditEvents: { orderBy: { occurredAt: "desc" as const }, take: 30 } } },
  versions: { orderBy: { version: "desc" as const } }
} satisfies Prisma.SalesDocumentJacketInclude;
type Jacket = Prisma.SalesDocumentJacketGetPayload<{ include: typeof include }>;
type Transaction = Prisma.TransactionClient;

async function lockRentalCheckoutDraft(db: Transaction, jacket: Jacket) {
  const dealNumber = Number(jacket.dealNumber);
  const drafts = await db.dealDeskDraft.findMany({
    where: { organizationId: jacket.organizationId, pathway: jacket.pathway, OR: [
      { id: jacket.dealReference },
      { snapshot: { path: ["jackets", jacket.pathway], equals: jacket.id } },
      ...(Number.isInteger(dealNumber) && dealNumber > 0 && dealNumber <= 2147483647 ? [{ dealNumber }] : [])
    ] },
    orderBy: { id: "asc" }, select: { id: true }
  });
  for (const draft of drafts) {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${dealOrganization() + ":deal-context:" + draft.id}, 0))`;
    const current = await db.dealDeskDraft.findUnique({ where: { id: draft.id }, select: { status: true, pathway: true } });
    if (current?.pathway !== jacket.pathway || ["ARCHIVED", "CANCELLED", "LOST"].includes(current.status) ||
      await db.vehicleUseBooking.count({ where: { contextId: draft.id, status: "CANCELLED" } })) {
      throw new SalesDocumentsError("This assignment is inactive. Keep the existing paperwork and start a new assignment if needed.", 409);
    }
  }
}

export function requireSalesDocumentsUser(actor: AuthenticatedUser | null, elevated = false) {
  if (!actor?.isActive) throw new SalesDocumentsError("Sign in to access Sales Documents.", 401);
  if (!canOpenDocumentLibrary(actor) || (elevated && !resolveDocumentLibraryPermission({ actor, action: "waiveRequirement", linkedRecordAccess: true }).allowed)) throw new SalesDocumentsError("Your role does not permit this document action.", 403);
  return actor;
}

function organization() { return resolveDocumentStorageRuntimeFromEnv().organizationId; }
function text(value: unknown, max = 240) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }
function json(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value)); }
function metadata(value: Prisma.JsonValue | null) { return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
function requirements(jacket: Jacket) {
  const saved = currentSalesDocumentRequirements(jacket.pathway, jacket.requirements as unknown as SalesDocumentRequirement[]);
  if (!isSalesDocumentPathway(jacket.pathway)) return saved;
  return [...saved, ...salesDocumentRequirements(jacket.pathway).filter(item =>
    [LIMITED_POA_ID, SECURE_POA_ID].includes(item.id) && !saved.some(existing => existing.id === item.id))];
}

async function clearPaperworkStatusForProof(db: Transaction, jacket: Jacket, actor: AuthenticatedUser, type: string, clearWork = true) {
  const reqs = requirements(jacket);
  const item = reqs.find(requirement => requirement.id === type);
  if (!item || (!item.notNeeded && (!item.workStatus || !clearWork))) return;
  const hadNotNeeded = Boolean(item.notNeeded);
  delete item.notNeeded;
  if (clearWork) delete item.workStatus;
  await db.salesDocumentJacket.update({ where: { id: jacket.id }, data: { requirements: json(reqs) } });
  await audit(db, jacket, actor, hadNotNeeded ? "NOT_NEEDED_CLEARED" : "PAPERWORK_WORK_STATUS_CLEARED", `${item.label}: proof updated. The previous status remains in history.`);
}

function documents(jacket: Jacket, excluded = false): JacketDocument[] {
  return [...jacket.packet.documents].filter(({ document }) => isExcludedSalesDocument(document.classificationSnapshot) === excluded).sort((left, right) => right.document.createdAt.getTime() - left.document.createdAt.getTime()).map(({ document }) => {
    const meta = metadata(document.classificationSnapshot);
    return { id: document.id, type: document.documentType, reviewed: document.status === "ACCEPTED", signed: meta.signed === true, source: document.source, versionId: document.currentVersionId ?? "", checksum: document.checksumSha256 ?? "", fileName: document.fileName, contentType: document.contentType ?? "application/octet-stream" };
  });
}

async function repairChargeRecorded(db: Transaction, jacket: Jacket) {
  return Boolean(await db.documentLibraryAuditEvent.findFirst({
    where: { packetId: jacket.packetId, organizationId: jacket.organizationId, action: "DEAL_FINANCIAL_RECORDED",
      OR: [{ metadata: { path: ["kind"], equals: "PAYMENT" } }, { metadata: { path: ["kind"], equals: "AGREED_AMOUNT" }, NOT: { metadata: { path: ["amountCents"], equals: 0 } } }] },
    select: { id: true }
  }));
}

function preservedDocumentIds(jacket: Jacket) {
  return new Set(jacket.versions.flatMap(version => {
    const entries = metadata(version.snapshot).documents;
    return Array.isArray(entries) ? entries.flatMap(entry => {
      const id = metadata(entry).id;
      return typeof id === "string" && id ? [id] : [];
    }) : [];
  }));
}

function view(jacket: Jacket) {
  const phase: PacketPhase = ["daily-rental", "vehicle-loaner", "test-drive"].includes(jacket.pathway) ? (jacket.versions.some((version) => version.phase === "CHECKOUT") ? "RETURN" : "CHECKOUT") : "CLOSING";
  const docs = documents(jacket);
  const closedReturnVersion = jacket.versions[0];
  const quickClosedReturn = jacket.state === "CLOSED" && jacket.pathway === "vehicle-loaner" && closedReturnVersion?.phase === "RETURN" &&
    closedReturnVersion.disposition === "CLOSED" && (metadata(closedReturnVersion.snapshot).settlement as { kind?: string } | undefined)?.kind === "NO_CHARGE_CONFIRMED";
  const checklist = closingChecklist(requirements(jacket), docs, phase).map(row => quickClosedReturn &&
    ["return-condition", "return-receipt"].includes(row.id) ? { ...row, ready: true, blocker: false, recordedReturnCheck: true } : row);
  const closingReview = (jacket.closingReview ?? null) as ClosingReview | null;
  return {
    id: jacket.id, packetId: jacket.packetId, dealNumber: jacket.dealNumber, pathway: jacket.pathway,
    pathwayLabel: SALES_DOCUMENT_PATHWAYS[jacket.pathway as keyof typeof SALES_DOCUMENT_PATHWAYS],
    customerId: jacket.customerId, customerName: jacket.customerName, vehicleReference: jacket.vehicleReference, vin: jacket.vin, stockNumber: jacket.stockNumber,
    state: jacket.state, revision: jacket.revision, phase, requirements: requirements(jacket), checklist,
    closingReview, closingReadiness: closingReviewSummary(closingReview, jacket.revision),
    preservedDocumentIds: [...preservedDocumentIds(jacket)],
    documents: docs, updatedAt: jacket.updatedAt.toISOString(),
    excludedDocumentCount: jacket.packet.documents.filter(({ document }) => isExcludedSalesDocument(document.classificationSnapshot)).length,
    versions: jacket.versions.map((item) => ({ id: item.id, version: item.version, phase: item.phase, disposition: item.disposition, finalizedAt: item.finalizedAt.toISOString(), finalizedBy: text(metadata(item.snapshot).finalizedByName) || item.finalizedByUserId })),
    history: jacket.packet.auditEvents.map((event) => ({ id: event.id, action: event.action, note: event.note, actorId: text(metadata(event.metadata).actorName) || event.actorUserId, at: event.occurredAt.toISOString() }))
  };
}
export type SalesDocumentJacketView = ReturnType<typeof view>;

async function findJacket(id: string, db: Transaction = prisma) {
  const jacket = await db.salesDocumentJacket.findFirst({ where: { id, organizationId: organization() }, include });
  if (!jacket) throw new SalesDocumentsError("Deal jacket was not found.", 404);
  return jacket;
}

async function audit(db: Transaction, jacket: Pick<Jacket, "id" | "packetId" | "organizationId">, actor: AuthenticatedUser, action: string, note: string, extra: Record<string, unknown> = {}) {
  await db.documentLibraryAuditEvent.create({ data: { organizationId: jacket.organizationId, packetId: jacket.packetId, subjectType: "PACKET", subjectId: jacket.packetId, action, note, actorUserId: actor.id, metadata: json({ ...extra, actorName: actor.name }), idempotencyKey: randomUUID() } });
}

async function lock(db: Transaction, jacket: Jacket, expectedRevision: unknown) {
  if (!Number.isInteger(expectedRevision) || expectedRevision !== jacket.revision) throw new SalesDocumentsError("This jacket changed. Refresh it before saving.", 409);
  const result = await db.salesDocumentJacket.updateMany({ where: { id: jacket.id, organizationId: jacket.organizationId, revision: jacket.revision }, data: { revision: { increment: 1 } } });
  if (result.count !== 1) throw new SalesDocumentsError("Another staff member changed this jacket. Refresh it before saving.", 409);
}

// Invoked only after the caller verifies a completed, no-charge loaner inspection.
export async function closeCourtesyLoanerPacket(db: Transaction, user: AuthenticatedUser, input: {
  jacketId: string; draftId: string; bookingId: string; customerId: string | null; vin: string; inspection: unknown;
}) {
  const jacket = await findJacket(input.jacketId, db);
  if (jacket.pathway !== "vehicle-loaner" || jacket.customerId !== input.customerId || jacket.vin !== input.vin ||
      jacket.state !== "CHECKED_OUT" || !jacket.versions.some(row => row.phase === "CHECKOUT") ||
      jacket.versions.some(row => row.phase === "RETURN")) {
    throw new SalesDocumentsError("Use settlement or existing paperwork to finish this agreement. Its current packet cannot use quick closeout.", 409);
  }
  await lock(db, jacket, jacket.revision);
  const ledgerScope = { organizationId: jacket.organizationId, OR: [{ packetId: jacket.packetId }, { subjectType: "DEAL", subjectId: input.draftId }] };
  const activity = await db.documentLibraryAuditEvent.findMany({ where: { ...ledgerScope,
    action: { in: ["DEAL_FINANCIAL_RECORDED", "DEAL_RENTAL_PAYMENT_RECORDED", "RENTAL_INCIDENT_RECORDED", "RENTAL_INCIDENT_CLAIM_RECORDED"] },
  }, select: { action: true, metadata: true } });
  const financialOrIncident = activity.some(event => event.action !== "DEAL_FINANCIAL_RECORDED" ||
    metadata(event.metadata).kind !== "AGREED_AMOUNT" || metadata(event.metadata).amountCents !== 0);
  const current = view(jacket);
  if (financialOrIncident || current.documents.some(doc => doc.type === "return-receipt")) {
    throw new SalesDocumentsError("This loaner has recorded financial activity, a receipt, or an incident. Use Settlement or existing paperwork instead.", 409);
  }
  if (current.checklist.some(row => row.blocker && !["return-condition", "return-receipt"].includes(row.id))) {
    throw new SalesDocumentsError("This agreement has additional return requirements. Open Settlement or existing paperwork to review them.", 409);
  }
  const included = current.documents.filter(doc => doc.reviewed);
  for (const doc of included) {
    const source = jacket.packet.documents.find(link => link.documentId === doc.id)!.document;
    await storedBytes(source.storageReference, doc.checksum);
  }
  const version = (jacket.versions[0]?.version ?? 0) + 1;
  const receipt = await db.salesDocumentPacketVersion.create({ data: {
    jacketId: jacket.id, version, phase: "RETURN", disposition: "CLOSED", finalizedByUserId: user.id,
    snapshot: json({ customerName: jacket.customerName, customerId: jacket.customerId, pathway: jacket.pathway,
      dealNumber: jacket.dealNumber, vehicleReference: jacket.vehicleReference, vin: jacket.vin,
      checklist: current.checklist.map(row => ["return-condition", "return-receipt"].includes(row.id)
        ? { ...row, ready: true, blocker: false, resolution: "RECORDED_IN_RETURN_FORM" } : row),
      documents: included, inspection: input.inspection, bookingId: input.bookingId,
      settlement: { kind: "NO_CHARGE_CONFIRMED", amountCents: 0, by: user.id }, finalizedByName: user.name, templateVersion: 1,
    }),
  }, select: { id: true } });
  await db.salesDocumentJacket.update({ where: { id: jacket.id }, data: { state: "CLOSED" } });
  await audit(db, jacket, user, "PACKET_FINALIZED", "Satisfactory return inspection and no-charge closeout recorded. No payment or refund posted.", { bookingId: input.bookingId, version });
  return receipt.id;
}

export async function listSalesDocumentJackets(actor: AuthenticatedUser | null, query = "", pathway = "", customerId = "") {
  requireSalesDocumentsUser(actor);
  const search = text(query);
  return (await prisma.salesDocumentJacket.findMany({ where: {
    organizationId: organization(), ...(pathway && isSalesDocumentPathway(pathway) ? { pathway } : {}), ...(customerId ? { customerId } : {}),
    ...(search ? { OR: ["customerName", "vehicleReference", "vin", "stockNumber", "dealNumber"].map((field) => ({ [field]: { contains: search, mode: "insensitive" } })) } : {})
  }, include, orderBy: { updatedAt: "desc" }, take: 100 })).map(view);
}

export async function getSalesDocumentJacket(actor: AuthenticatedUser | null, id: string) { requireSalesDocumentsUser(actor); return view(await findJacket(id)); }

export async function createSalesDocumentJacket(actor: AuthenticatedUser | null, raw: Record<string, unknown>, transaction?: Transaction) {
  const user = requireSalesDocumentsUser(actor);
  const pathway = text(raw.pathway);
  if (!isSalesDocumentPathway(pathway)) throw new SalesDocumentsError("Choose a supported deal pathway.");
  const customerName = text(raw.customerName), vehicleReference = text(raw.vehicleReference), dealReference = text(raw.dealReference) || randomUUID();
  if (!customerName || !vehicleReference) throw new SalesDocumentsError("Customer and vehicle are required.");
  const organizationId = organization();
  const execute = async (db: Transaction) => {
    const existing = await db.salesDocumentJacket.findUnique({ where: { organizationId_dealReference_pathway: { organizationId, dealReference, pathway } }, include });
    if (existing) {
      if (existing.customerName !== customerName || existing.vehicleReference !== vehicleReference) throw new SalesDocumentsError("This deal reference belongs to a different customer or vehicle.", 409);
      return view(existing);
    }
    const id = `jacket-${randomUUID()}`, packetId = `sales-packet-${randomUUID()}`;
    await db.documentLibraryPacket.create({ data: { id: packetId, organizationId, ownerType: "SALE", ownerId: id, ownerLabel: customerName, packetType: pathway, workflow: "SALES_DOCUMENTS", title: `${customerName} - ${SALES_DOCUMENT_PATHWAYS[pathway]}`, createdByUserId: user.id } });
    const jacket = await db.salesDocumentJacket.create({ data: { id, packetId, organizationId, dealReference, dealNumber: text(raw.dealNumber) || `DD-${id.slice(-8).toUpperCase()}`, pathway, customerName, customerId: text(raw.customerId) || null, vehicleReference, vin: text(raw.vin) || null, stockNumber: text(raw.stockNumber) || null, requirements: json(salesDocumentRequirements(pathway)), createdByUserId: user.id }, include });
    await audit(db, jacket, user, "JACKET_CREATED", `Created ${SALES_DOCUMENT_PATHWAYS[pathway]} jacket for ${customerName}.`);
    return view(jacket);
  };
  if (transaction) return execute(transaction);
  return prisma.$transaction(execute).catch(async (error: unknown) => {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const existing = await prisma.salesDocumentJacket.findUnique({ where: { organizationId_dealReference_pathway: { organizationId, dealReference, pathway } }, include });
    if (!existing) throw error;
    if (existing.customerName !== customerName || existing.vehicleReference !== vehicleReference) throw new SalesDocumentsError("This deal reference belongs to a different customer or vehicle.", 409);
    return view(existing);
  });
}

async function storedBytes(reference: string, checksum: string) {
  const runtime = resolveDocumentStorageRuntimeFromEnv();
  if (!runtime.localPrivateRoot || !reference.startsWith("local-private://")) throw new SalesDocumentsError("The original file is not available from the configured storage.", 503);
  const root = resolve(runtime.localPrivateRoot), path = resolve(root, reference.slice("local-private://".length));
  if (!path.startsWith(`${root}${sep}`)) throw new SalesDocumentsError("Invalid document storage reference.");
  const bytes = await readFile(path).catch(() => { throw new SalesDocumentsError("The original file could not be retrieved. Restore document storage before continuing.", 503); });
  if (createHash("sha256").update(bytes).digest("hex") !== checksum) throw new SalesDocumentsError("Document integrity verification failed.", 409);
  return bytes;
}

async function requireLinkedSoldPaperwork(db: Transaction, jacket: Jacket, user: AuthenticatedUser, draftId: unknown) {
  if (!text(draftId) || user.dealsRestricted || !["SALES", "LEASING"].includes(dealGroup(jacket.pathway))) {
    throw new SalesDocumentsError("Open the checklist on an accessible sold deal.", 403);
  }
  const draft = await db.dealDeskDraft.findFirst({ where: { id: text(draftId), organizationId: jacket.organizationId, status: "SOLD", pathway: jacket.pathway,
    ...(!canManageAssignments(user) || !resolveDocumentLibraryPermission({ actor: user, action: "waiveRequirement", linkedRecordAccess: true }).allowed ? { ownerUserId: user.id } : {}),
  } });
  if (!draft) throw new SalesDocumentsError("This sold deal is not available to your account.", 404);
  await resolveSoldPaperworkPacket(db, jacket.organizationId, draft, jacket.id);
}

function soldPaperworkTypeAllowed(jacket: Jacket, type: string) {
  return type === "supplemental" || requirements(jacket).some(item => item.id === type && item.phase === "CLOSING");
}

export async function saveSalesDocument(actor: AuthenticatedUser | null, id: string, input: { bytes: Uint8Array; fileName: string; contentType: string; documentType: string; generated?: boolean; generationFingerprint?: string; signed?: boolean; expectedRevision?: number; soldDraftId?: string; captureMethod?: "DOCUMENT_SCAN" | "VEHICLE_CONDITION" }) {
  const user = requireSalesDocumentsUser(actor);
  const jacket = await findJacket(id);
  const documentType = normalizeSalesDocumentType(text(input.documentType)) || "supplemental";
  if (documentType === SECURE_POA_ID && (input.generated || !jacket.customerId || !jacket.vin || !requirements(jacket).some(item => item.id === SECURE_POA_ID))) {
    throw new SalesDocumentsError("Attach the completed official Secure POA to a sales or lease jacket with a linked customer and VIN.");
  }
  async function checkUploadScope(db: Transaction, current: Jacket) {
    if (input.captureMethod === "VEHICLE_CONDITION") {
      const phase = view(current).phase;
      const requiredType = phase === "CHECKOUT" ? "release-condition" : phase === "RETURN" ? "return-condition" : null;
      if (!requiredType || documentType !== requiredType || !requirements(current).some(item => item.id === requiredType && item.phase === phase) || !Number.isInteger(input.expectedRevision)) throw new SalesDocumentsError("Open the current checkout or return inspection and refresh before saving.", 409);
      if (current.state === "CLOSED" || current.state === "DELIVERED_FUNDING_PENDING" || current.state === "UNWIND_PENDING") throw new SalesDocumentsError("This inspection is locked. Open an authorized correction first.", 409);
    }

    if (current.state === "CLOSED" && !input.generated && input.soldDraftId && Number.isInteger(input.expectedRevision)) {
      await requireLinkedSoldPaperwork(db, current, user, input.soldDraftId);
      if (!soldPaperworkTypeAllowed(current, documentType)) throw new SalesDocumentsError("Choose a document type on this sold deal's checklist.");
      return true;
    }
    if (["CLOSED", "DELIVERED_FUNDING_PENDING", "UNWIND_PENDING"].includes(current.state)) {
      throw new SalesDocumentsError("Open the linked sold deal to add paperwork. Funding and unwind holds remain locked.", 409);
    }
    return false;
  }
  const lateUpload = await checkUploadScope(prisma, jacket);
  if (!input.bytes.length || input.bytes.length > 25 * 1024 * 1024) throw new SalesDocumentsError("Choose a file up to 25 MB.");
  if (input.captureMethod && (input.generated || input.contentType !== "application/pdf")) throw new SalesDocumentsError("Save captured evidence as a PDF for staff review.");
  if (!input.generated) {
    const bytes = Buffer.from(input.bytes);
    if (input.contentType === "application/pdf") {
      if (bytes.subarray(0, 5).toString() !== "%PDF-") throw new SalesDocumentsError("This file is not a PDF.");
      const pdf = await PDFDocument.load(bytes).catch(() => { throw new SalesDocumentsError("Upload a readable, unencrypted PDF."); });
      if (pdf.getPageCount() < 1 || pdf.getPageCount() > MAX_SALES_SCAN_PAGES) throw new SalesDocumentsError(`Include 1–${MAX_SALES_SCAN_PAGES} pages per sales document.`);
    } else if (input.contentType === "image/png") {
      if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new SalesDocumentsError("This file is not a PNG image.");
    } else if (input.contentType === "image/jpeg") {
      if (bytes.subarray(0, 3).toString("hex") !== "ffd8ff") throw new SalesDocumentsError("This file is not a JPEG image.");
    } else throw new SalesDocumentsError("Upload a PDF, PNG, or JPEG file.");
  }
  const prepared = input.generated ? jacket.packet.documents.find(({ document }) =>
    !isExcludedSalesDocument(document.classificationSnapshot) && document.source === "GENERATED" && document.documentType === documentType)?.document : undefined;
  if (prepared && (!input.generationFingerprint || metadata(prepared.classificationSnapshot).generationFingerprint === input.generationFingerprint)) {
    await storedBytes(prepared.storageReference, prepared.checksumSha256 ?? "");
    return view(jacket);
  }
  if (input.captureMethod || lateUpload) {
    const checksum = createHash("sha256").update(input.bytes).digest("hex");
    const existing = jacket.packet.documents.find(({ document }) =>
      !isExcludedSalesDocument(document.classificationSnapshot) && document.source === "MANUAL_UPLOAD" && document.documentType === documentType && document.checksumSha256 === checksum);
    if (existing) {
      await storedBytes(existing.document.storageReference, checksum);
      return view(jacket);
    }
  }
  const runtime = resolveDocumentStorageRuntimeFromEnv();
  if (!runtime.adapter) throw new SalesDocumentsError("Permanent document storage is not configured. The document was not saved.", 503);
  const documentId = prepared?.id ?? `sales-doc-${randomUUID()}`, versionId = `sales-object-${randomUUID()}`;
  const version = prepared ? Math.max(0, ...prepared.versions.map(item => item.version)) + 1 : 1;
  const adapter = runtime.adapter;
  await prisma.$transaction(async (db) => {
    const current = await findJacket(id, db);
    const appended = await checkUploadScope(db, current);
    await lock(db, current, input.expectedRevision ?? jacket.revision);
    const object = await adapter.writeObject({ bytes: input.bytes, fileName: input.fileName, contentType: input.contentType, documentId, organizationId: jacket.organizationId, owner: { type: "SALE", id: jacket.id, label: jacket.customerName }, version });
    await storedBytes(object.reference, object.checksumSha256);
    await clearPaperworkStatusForProof(db, current, user, documentType);
    const file = { storageProvider: "INTERNAL" as const, storageReference: object.reference, checksumSha256: object.checksumSha256, sizeBytes: object.sizeBytes, contentType: object.contentType, fileName: input.fileName };
    const classificationSnapshot = json({ jacketId: id, ...(appended ? { addedAfterFinalization: true } : {}), signed: !input.generated && input.signed === true, ...(input.captureMethod ? { captureMethod: input.captureMethod } : {}), ...(input.generationFingerprint ? { generationFingerprint: input.generationFingerprint } : {}) });
    const versionRecord = { ...file, id: versionId, organizationId: jacket.organizationId, version, createdByUserId: user.id };
    if (prepared) {
      await db.documentLibraryDocument.update({ where: { id: documentId }, data: { ...file, currentVersionId: versionId, status: "PENDING_REVIEW", classificationSnapshot, versions: { create: versionRecord } } });
      await audit(db, jacket, user, "DOCUMENT_REGENERATED", `${input.fileName} saved as working form version ${version}.`);
      return;
    }
    await db.documentLibraryDocument.create({ data: { ...file, id: documentId, organizationId: jacket.organizationId, ownerType: "SALE", ownerId: id, ownerLabel: jacket.customerName, documentType, status: "PENDING_REVIEW", sensitivity: "CONFIDENTIAL", source: input.generated ? "GENERATED" : "MANUAL_UPLOAD", retentionCategory: "SALE_DEAL_PACKET", currentVersionId: versionId, classificationSnapshot, createdByUserId: user.id, versions: { create: versionRecord }, packetLinks: { create: { organizationId: jacket.organizationId, packetId: jacket.packetId, linkedByUserId: user.id } } } });
    await audit(db, current, user, appended ? "DOCUMENT_ADDED_AFTER_FINALIZATION" : "DOCUMENT_SAVED", `${input.fileName} saved as ${input.generated ? "working form" : input.captureMethod === "VEHICLE_CONDITION" ? "vehicle condition PDF pending review" : input.captureMethod ? "scanned PDF pending review" : "uploaded document"}.`);
  });
  return getSalesDocumentJacket(user, id);
}

export async function updateSalesDocumentJacket(actor: AuthenticatedUser | null, id: string, raw: Record<string, unknown>, transaction?: Transaction, completionMode?: "recorded-sale" | "deal-unwind" | "deal-correction") {
  const scopedAddendum = Boolean(transaction && completionMode === "deal-correction" && raw.action === "ADDENDUM");
  const user = requireSalesDocumentsUser(actor, !scopedAddendum && ["WAIVE", "MARK_NOT_NEEDED", "CONFIRM_NO_CHARGE_REPAIR", "CLOSING_REVIEW", "ADDENDUM", "REQUEST_UNWIND"].includes(String(raw.action)));
  const execute = async (db: Transaction) => {
    const jacket = await findJacket(id, db);
    if (user.dealStatusRestricted && ["ADDENDUM", "FINALIZE", "REQUEST_UNWIND"].includes(String(raw.action)) && ["SALES", "LEASING"].includes(dealGroup(jacket.pathway))) throw new SalesDocumentsError("A General Manager has turned off your deal status changes.", 403);
    const completingSale = completionMode === "recorded-sale" && raw.action === "FINALIZE" && raw.disposition !== "DELIVERED_FUNDING_PENDING" && ["SALES", "LEASING"].includes(dealGroup(jacket.pathway));
    if (raw.action === "REQUEST_UNWIND" && completionMode !== "deal-unwind") {
      throw new SalesDocumentsError("Start unwind review from the linked deal's status menu.", 409);
    }
    if (raw.action === "FINALIZE" && completionMode !== "recorded-sale" && ["SALES", "LEASING"].includes(dealGroup(jacket.pathway))) {
      const related = await db.dealDeskDraft.findMany({
        where: { organizationId: jacket.organizationId, pathway: jacket.pathway, status: "PENDING", OR: [
          { id: jacket.dealReference }, { snapshot: { path: ["jackets", jacket.pathway], equals: jacket.id } },
        ] },
        select: { status: true, statusHistory: true },
      });
      if (related.some(draft => isDealCorrectionPending(draft.status, draft.statusHistory))) {
        throw new SalesDocumentsError("Save corrections and mark the linked deal Sold before finalizing its paperwork.", 409);
      }
    }
    await lock(db, jacket, raw.revision);
    const note = text(raw.note, 1000);
    if (raw.action === "DOCUMENT_AUDIT") {
      const document = jacket.packet.documents.find(item => item.documentId === raw.documentId)?.document;
      if (!document || isExcludedSalesDocument(document.classificationSnapshot)) throw new SalesDocumentsError("Choose a current document on this deal.", 404);
      const job = await db.documentReadingJob.findFirst({ where: { id: text(raw.jobId), organizationId: jacket.organizationId, createdByUserId: user.id, purpose: "SALES", status: "READY", checksumSha256: document.checksumSha256 ?? "" } });
      const review = metadata(job?.review ?? null);
      if (!job || review.confirmed !== true) throw new SalesDocumentsError("Finish and confirm the saved read of this exact document before recording its audit.");
      const fields = Object.fromEntries(Object.entries(metadata(review.fields as Prisma.JsonValue)).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      const assessment = assessSalesDocument(fields, jacket);
      await audit(db, jacket, user, "DOCUMENT_AUDIT_RECORDED", `${document.fileName}: ${assessment.status}. Signatures and document acceptance remain separate.`, { documentId: document.id, checksum: document.checksumSha256, jobId: job.id, reviewVersion: job.reviewVersion, assessment });
    } else if (raw.action === "CLOSING_REVIEW") {
      if (!suggestedClosingPathway(jacket.pathway)) throw new SalesDocumentsError("Purchase closing reviews are not supported for this jacket's operational pathway.");
      const review = { ...prepareClosingReview(raw, user.id, jacket.revision + 1), savedByName: user.name };
      await db.salesDocumentJacket.update({ where: { id }, data: { closingReview: json(review) } });
      await audit(db, jacket, user, "CLOSING_REVIEW_SAVED", `Saved preparation review for ${review.pathway}. Not a signing, funding or release authorization.`, { closingReview: review });
    } else if (raw.action === "NOTE") {
      if (!note) throw new SalesDocumentsError("Enter an update before saving.");
      await audit(db, jacket, user, "STAFF_UPDATE", note);
    } else if (raw.action === "ADDENDUM") {
      if (jacket.state !== "CLOSED" && jacket.state !== "DELIVERED_FUNDING_PENDING") throw new SalesDocumentsError("This jacket is already open.");
      if (!note) throw new SalesDocumentsError("Record the reason for opening an addendum.");
      await db.salesDocumentJacket.update({ where: { id }, data: { state: "WORKING" } });
      await audit(db, jacket, user, "ADDENDUM_OPENED", note);
    } else if (raw.action === "REQUEST_UNWIND") {
      const hasFinalVersion = jacket.versions.some(version => ["CLOSED", "DELIVERED_FUNDING_PENDING"].includes(version.disposition));
      if (!["CLOSED", "DELIVERED_FUNDING_PENDING"].includes(jacket.state) && !(jacket.state === "WORKING" && hasFinalVersion)) throw new SalesDocumentsError("Only a finalized deal or a correction with a preserved final packet can start unwind review.", 409);
      if (!note) throw new SalesDocumentsError("Record why this deal is being unwound.");
      await db.salesDocumentJacket.update({ where: { id }, data: { state: "UNWIND_PENDING" } });
      await audit(db, jacket, user, "UNWIND_REQUESTED", `${note} Review pending. Original final packets preserved. Customer refunds, lender funding, title, vehicle return and tax corrections must be reconciled separately. No funds were reversed.`);
    } else {
      const checklistAction = raw.action === "REVIEW_PAPERWORK_PAYMENT" || raw.action === "CHECK_SOLD_PAPERWORK_ITEM" || raw.action === "SAVE_SOLD_PAPERWORK_NOTE";
      const lateReview = jacket.state === "CLOSED" && raw.action === "REVIEW" && Boolean(raw.draftId);
      if (jacket.state === "UNWIND_PENDING" || (jacket.state === "DELIVERED_FUNDING_PENDING" && !completingSale) ||
        (jacket.state === "CLOSED" && !checklistAction && !lateReview)) {
        throw new SalesDocumentsError("This packet is locked. A manager must open a correction to change finalized documents.", 409);
      }
      if (checklistAction) {
        await requireLinkedSoldPaperwork(db, jacket, user, raw.draftId);
        if (raw.action === "SAVE_SOLD_PAPERWORK_NOTE") {
          const reqs = requirements(jacket), item = reqs.find(item => item.id === raw.requirementId && item.phase === "CLOSING");
          const explanation = typeof raw.note === "string" ? raw.note.trim() : "";
          if (!item || !explanation || explanation.length > 240) throw new SalesDocumentsError("Choose a checklist item and enter a note of up to 240 characters.");
          item.paperworkNote = { by: user.id, at: new Date().toISOString(), note: explanation };
          await db.salesDocumentJacket.update({ where: { id }, data: { requirements: json(reqs) } });
          await audit(db, jacket, user, "PAPERWORK_NOTE_SAVED", `${item.label}: ${explanation}`, { requirementId: item.id });
          return view(await findJacket(id, db));
        }
        if (typeof raw.checked !== "boolean") throw new SalesDocumentsError("Choose whether the paperwork item is complete.");
        const payment = raw.action === "REVIEW_PAPERWORK_PAYMENT";
        const requirementId = payment ? "funding-proof" : raw.requirementId;
        const reqs = requirements(jacket), item = reqs.find(item => item.id === requirementId && item.phase === "CLOSING");
        if (!item || (!payment && item.id === "funding-proof") || item.notNeeded) throw new SalesDocumentsError("Choose an applicable item on this sold deal.", 409);
        const field = payment ? "paymentPaperworkReview" : "staffPaperworkCheck";
        if (raw.checked) { item[field] = { by: user.id, at: new Date().toISOString() }; delete item.workStatus; }
        else delete item[field];
        await db.salesDocumentJacket.update({ where: { id }, data: { requirements: json(reqs) } });
        await audit(db, jacket, user, payment ? (raw.checked ? "PAPERWORK_PAYMENT_REVIEWED" : "PAPERWORK_PAYMENT_REOPENED") : (raw.checked ? "PAPERWORK_ITEM_CHECKED" : "PAPERWORK_ITEM_REOPENED"),
          payment ? (raw.checked ? "Payment reviewed for paperwork only. No payment posted or funding verified." : "Payment checklist reopened. Payment and funding records are unchanged.")
            : item.label + (raw.checked ? ": staff marked task complete. No document was accepted by this action." : ": staff reopened the task."), { requirementId: item.id });
      } else if (raw.action === "EXCLUDE_DOCUMENT") {
        const document = jacket.packet.documents.find(item => item.documentId === raw.documentId)?.document;
        if (!document) throw new SalesDocumentsError("Document is not part of this jacket.", 404);
        if (!note) throw new SalesDocumentsError("Record why this attachment was uploaded by mistake.");
        if (isExcludedSalesDocument(document.classificationSnapshot)) throw new SalesDocumentsError("This attachment is already excluded. Refresh the Documents section.", 409);
        const preserved = preservedDocumentIds(jacket).has(document.id);
        if (preserved) requireSalesDocumentsUser(user, true);
        await db.documentLibraryDocument.update({ where: { id: document.id }, data: { status: "REJECTED", sensitivity: "RESTRICTED", updatedByUserId: user.id, classificationSnapshot: json({ ...metadata(document.classificationSnapshot), excludedFromDeal: true, excludedAt: new Date().toISOString(), excludedBy: user.id, exclusionReason: note }) } });
        await audit(db, jacket, user, "DOCUMENT_EXCLUDED", `${document.fileName}: uploaded by mistake. ${note} Excluded from current requirements and future packets; earlier final versions preserved.`, { documentId: document.id, preserved });
      } else if (raw.action === "REVIEW") {
        const link = jacket.packet.documents.find((item) => item.documentId === raw.documentId);
        if (!link) throw new SalesDocumentsError("Document is not part of this jacket.", 404);
        if (isExcludedSalesDocument(link.document.classificationSnapshot)) throw new SalesDocumentsError("This attachment was excluded from the deal. Upload the correct document instead.", 409);
        if (lateReview) {
          await requireLinkedSoldPaperwork(db, jacket, user, raw.draftId);
          if (link.document.source !== "MANUAL_UPLOAD" || link.document.status !== "PENDING_REVIEW" ||
            !soldPaperworkTypeAllowed(jacket, link.document.documentType) ||
            (raw.documentType !== undefined && raw.documentType !== link.document.documentType)) {
            throw new SalesDocumentsError("Only an unreviewed upload can be accepted here. To change an original, ask a manager to correct the packet.", 409);
          }
        }
        const referenced = preservedDocumentIds(jacket).has(link.documentId);
        if (referenced) throw new SalesDocumentsError("This document is preserved in a final packet. Upload a corrected copy instead.", 409);
        await storedBytes(link.document.storageReference, link.document.checksumSha256 ?? "");
        if (raw.signed === true && link.document.source === "GENERATED") throw new SalesDocumentsError("Upload the signed copy before marking signatures verified.");
        const type = normalizeSalesDocumentType(text(raw.documentType) || link.document.documentType);
        if ((type === SECURE_POA_ID || link.document.documentType === SECURE_POA_ID) && (
          type !== SECURE_POA_ID || link.document.documentType !== SECURE_POA_ID || !jacket.customerId || !jacket.vin ||
          raw.signed !== true || raw.poaVerified !== true || link.document.source === "GENERATED"
        )) throw new SalesDocumentsError("Verify the uploaded official Secure POA, matching customer and VIN, required disclosures, signatures, dates and original before marking it reviewed.");
        if (type === LIMITED_POA_ID && raw.signed === true && raw.poaVerified !== true) {
          throw new SalesDocumentsError("Confirm legal and receiving-agency acceptance of the signed Limited POA before marking it reviewed.");
        }
        await db.documentLibraryDocument.update({ where: { id: link.documentId }, data: { documentType: type, status: "ACCEPTED", updatedByUserId: user.id, classificationSnapshot: json({ ...metadata(link.document.classificationSnapshot), signed: raw.signed === true, reviewedBy: user.id, reviewedAt: new Date().toISOString() }) } });
        const requirement = requirements(jacket).find(item => item.id === type);
        await clearPaperworkStatusForProof(db, jacket, user, type, !requirement?.signed || raw.signed === true);
        await audit(db, jacket, user, "DOCUMENT_REVIEWED", `${link.document.fileName}: ${type}${raw.signed === true ? "; signatures verified" : ""}.`);
        if (raw.poaVerified === true && [SECURE_POA_ID, LIMITED_POA_ID].includes(type)) {
          await audit(db, jacket, user, "POA_VERIFIED", type === SECURE_POA_ID ? "Official form, identity, disclosures, signatures, dates and original verified." : "Legal and receiving-agency acceptance confirmed for this signed Limited POA.");
        }
      } else if (raw.action === "CONFIRM_NO_CHARGE_REPAIR") {
        if (jacket.pathway !== "repairs") throw new SalesDocumentsError("Use this action on the separate warranty repair packet. It does not replace proof of funding on a sale or lease.", 409);
        const reqs = requirements(jacket), payment = reqs.find(item => item.id === "payment-proof");
        const docs = documents(jacket), invoice = currentRepairInvoice(docs);
        if (!payment || !invoice || invoice.id !== raw.documentId) throw new SalesDocumentsError("Upload and accept the current final repair invoice or work order first.", 409);
        if (raw.confirmed !== true) throw new SalesDocumentsError("Confirm that the reviewed invoice shows no amount due and no payment was received.");
        if (docs.some(doc => doc.type === "payment-proof") || await repairChargeRecorded(db, jacket)) throw new SalesDocumentsError("This packet already has payment or a charge recorded. Review that evidence instead.", 409);
        payment.noChargeRepair = { invoiceId: invoice.id, invoiceVersionId: invoice.versionId, by: user.id, at: new Date().toISOString() };
        delete payment.workStatus;
        await db.salesDocumentJacket.update({ where: { id }, data: { requirements: json(reqs) } });
        await audit(db, jacket, user, "NO_CHARGE_REPAIR_CONFIRMED", `Confirmed no charge against ${invoice.fileName}. No payment was posted.`, { documentId: invoice.id, versionId: invoice.versionId });
      } else if (raw.action === "WAIVE" || raw.action === "APPLICABILITY" || raw.action === "MARK_NOT_NEEDED" || raw.action === "SET_PAPERWORK_WORK_STATUS") {
        const reqs = requirements(jacket);
        const requirement = reqs.find((item) => item.id === raw.requirementId);
        if (!requirement) throw new SalesDocumentsError("Document requirement was not found.");
        if (raw.action === "WAIVE") {
          if (requirement.id === SECURE_POA_ID) throw new SalesDocumentsError("An applicable official Secure POA must be attached and verified before completion.");
          if (!note) throw new SalesDocumentsError("Record the reason for the document exception.");
          requirement.waiver = { by: user.id, at: new Date().toISOString(), reason: note };
          delete requirement.workStatus;
        } else if (raw.action === "MARK_NOT_NEEDED") {
          if (requirement.required || requirement.id === SECURE_POA_ID || requirement.waiver || documents(jacket).some(doc => doc.type === requirement.id)) {
            throw new SalesDocumentsError("Only an optional item without attached proof or an approved exception can be marked not needed.", 409);
          }
          if (requirement.phase !== view(jacket).phase) throw new SalesDocumentsError("This item is not part of the current checklist.", 409);
          if (requirement.notNeeded) throw new SalesDocumentsError("This optional item is already marked not needed.", 409);
          if (!note) throw new SalesDocumentsError("Record why this optional item does not apply.");
          requirement.notNeeded = { by: user.id, at: new Date().toISOString(), reason: note };
          delete requirement.workStatus;
        } else if (raw.action === "SET_PAPERWORK_WORK_STATUS") {
          const row = view(jacket).checklist.find(item => item.id === requirement.id);
          if (!row || row.ready || requirement.notNeeded) throw new SalesDocumentsError("Only open items in this checklist can have a staff status.", 409);
          const status = text(raw.workStatus);
          if (status === "CLEAR") {
            if (!requirement.workStatus) throw new SalesDocumentsError("There is no staff status to clear.", 409);
            delete requirement.workStatus;
          } else {
            if (!Object.hasOwn(PAPERWORK_WORK_STATUSES, status) || !note) throw new SalesDocumentsError("Choose a status and describe what is needed next.");
            requirement.workStatus = { status: status as PaperworkWorkStatus, by: user.id, at: new Date().toISOString(), note };
          }
        } else {
          if (raw.required !== true || requirement.required) throw new SalesDocumentsError("Required documents need an authorized exception to be waived.");
          requirement.required = true;
          delete requirement.notNeeded;
        }
        await db.salesDocumentJacket.update({ where: { id }, data: { requirements: json(reqs) } });
        const detail = raw.action === "SET_PAPERWORK_WORK_STATUS"
          ? requirement.workStatus ? `${PAPERWORK_WORK_STATUSES[requirement.workStatus.status]} — ${note}` : "Staff status cleared"
          : note || "Marked applicable";
        await audit(db, jacket, user, raw.action, `${requirement.label}: ${detail}`);
      } else if (raw.action === "FINALIZE") {
        const current = view(jacket), phase = current.phase;
        if (jacket.pathway === "repairs" && current.checklist.some(item => item.noChargeInvoiceId) && await repairChargeRecorded(db, jacket)) {
          throw new SalesDocumentsError("A charge or payment is now recorded. Upload and review the payment or settlement proof on this repair before finalizing.", 409);
        }
        if (isRentalPathway(jacket.pathway) && phase === "CHECKOUT") await lockRentalCheckoutDraft(db, jacket);
        if (["daily-rental", "vehicle-loaner"].includes(jacket.pathway) && phase === "RETURN" && !await db.vehicleUseBooking.count({ where: { agreementJacketId: jacket.id, checkedOutAt: { not: null }, returnedAt: { not: null }, status: { in: ["RETURNED", "RETURNED_REVIEW"] } } })) throw new SalesDocumentsError("Record actual checkout and return on the linked assignment before finalizing return paperwork.", 409);
        if (phase === "RETURN" && !jacket.versions.some((item) => item.phase === "CHECKOUT")) throw new SalesDocumentsError("Finalize checkout before receiving the vehicle.");
        const pending = current.checklist.filter((item) => item.blocker);
        const fundingPending = raw.disposition === "DELIVERED_FUNDING_PENDING" && ["outside-finance-one-pay", "finance"].includes(jacket.pathway);
        const blockers = pending.filter((item) => !(fundingPending && item.id === "funding-proof"));
        if (!completingSale && blockers.length) throw new SalesDocumentsError(`Complete staff review: ${blockers.map((item) => item.label).join(", ")}.`, 409);
        if (fundingPending && !note) throw new SalesDocumentsError("Record why delivery is permitted before funding.");
        if (fundingPending) requireSalesDocumentsUser(user, true);
        const included = documents(jacket).filter((doc) => doc.reviewed);
        for (const doc of included) {
          const source = jacket.packet.documents.find((link) => link.documentId === doc.id)!.document;
          await storedBytes(source.storageReference, doc.checksum);
        }
        const version = (jacket.versions[0]?.version ?? 0) + 1;
        await db.salesDocumentPacketVersion.create({ data: { jacketId: id, version, phase, disposition: fundingPending ? "DELIVERED_FUNDING_PENDING" : phase === "CHECKOUT" ? "CHECKED_OUT" : "CLOSED", finalizedByUserId: user.id, snapshot: json({ customerName: jacket.customerName, customerId: jacket.customerId, pathway: jacket.pathway, dealNumber: jacket.dealNumber, vehicleReference: jacket.vehicleReference, vin: jacket.vin, stockNumber: jacket.stockNumber, checklist: current.checklist, documents: included, note, ...(completingSale ? { completionMode, unreviewedChecklistItems: pending.map(item => item.id) } : {}), templateVersion: 1, finalizedByName: user.name }) } });
        await db.salesDocumentJacket.update({ where: { id }, data: { state: fundingPending ? "DELIVERED_FUNDING_PENDING" : phase === "CHECKOUT" ? "CHECKED_OUT" : "CLOSED" } });
        await audit(db, jacket, user, "PACKET_FINALIZED", completingSale ? `Version ${version} - Sale completed. Payment, funding, delivery and title were not verified by this action. ${note}` : `Version ${version} - ${phase}. ${note}`);
      } else throw new SalesDocumentsError("Choose a supported document action.");
    }
    return view(await findJacket(id, db));
  };
  return transaction ? execute(transaction) : prisma.$transaction(execute, { timeout: 30000 });
}

export async function getSalesDocumentContent(actor: AuthenticatedUser | null, id: string, documentId: string) {
  const user = requireSalesDocumentsUser(actor), jacket = await findJacket(id);
  const source = jacket.packet.documents.find((item) => item.documentId === documentId)?.document;
  if (!source) throw new SalesDocumentsError("Document was not found in this jacket.", 404);
  if (isExcludedSalesDocument(source.classificationSnapshot)) requireSalesDocumentsUser(user, true);
  const bytes = await storedBytes(source.storageReference, source.checksumSha256 ?? "");
  await audit(prisma, jacket, user, "DOCUMENT_OPENED", source.fileName);
  return { bytes, fileName: source.fileName, contentType: source.contentType ?? "application/octet-stream" };
}

export async function exportSalesDocumentPacket(actor: AuthenticatedUser | null, id: string, versionNumber: number, combined: boolean) {
  const user = requireSalesDocumentsUser(actor), jacket = await findJacket(id);
  const version = jacket.versions.find((item) => item.version === versionNumber);
  if (!version) throw new SalesDocumentsError("Choose a finalized packet version.", 404);
  const snapshot = version.snapshot as unknown as { documents: JacketDocument[] };
  if (jacket.packet.documents.some(item => isExcludedSalesDocument(item.document.classificationSnapshot) && snapshot.documents.some(doc => doc.id === item.documentId))) requireSalesDocumentsUser(user, true);
  const files: Record<string, Uint8Array> = { "packet-manifest.json": strToU8(JSON.stringify({ ...metadata(version.snapshot), finalizedAt: version.finalizedAt, finalizedBy: version.finalizedByUserId, version: version.version }, null, 2)) };
  const pdf = combined ? await PDFDocument.create() : null;
  for (const [index, doc] of snapshot.documents.entries()) {
    const source = await prisma.documentLibraryObjectVersion.findFirst({ where: { id: doc.versionId, organizationId: jacket.organizationId, documentId: doc.id } });
    if (!source || source.checksumSha256 !== doc.checksum) throw new SalesDocumentsError("The finalized document version could not be verified.", 409);
    const bytes = await storedBytes(source.storageReference, doc.checksum);
    files[`${index + 1}-${doc.fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`] = bytes;
    if (pdf) {
      if (doc.contentType === "application/pdf") {
        const input = await PDFDocument.load(bytes);
        for (const page of await pdf.copyPages(input, input.getPageIndices())) pdf.addPage(page);
      } else if (["image/png", "image/jpeg"].includes(doc.contentType)) {
        const image = doc.contentType === "image/png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
        const scale = Math.min(540 / image.width, 720 / image.height), page = pdf.addPage([612, 792]);
        page.drawImage(image, { x: 36, y: 792 - 36 - image.height * scale, width: image.width * scale, height: image.height * scale });
      } else throw new SalesDocumentsError("This packet contains a document that cannot be merged into PDF. Download originals instead.");
    }
  }
  if (pdf && !pdf.getPageCount()) throw new SalesDocumentsError("No documents are available for a combined PDF.");
  await audit(prisma, jacket, user, "PACKET_DOWNLOADED", `Final packet version ${versionNumber}, ${combined ? "combined PDF" : "original documents"}.`);
  return { bytes: pdf ? await pdf.save() : zipSync(files), contentType: pdf ? "application/pdf" : "application/zip", fileName: `${jacket.dealNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}-v${versionNumber}.${pdf ? "pdf" : "zip"}` };
}

function leaseGenerationFingerprint(raw: Record<string, unknown>) {
  const inputs = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "idempotencyKey" && key !== "preparedFormIds"));
  return createHash("sha256").update(JSON.stringify(inputs, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value)).digest("hex");
}

export async function archiveGeneratedSalesPacket(actor: AuthenticatedUser | null, raw: UnifiedCrmContractPacketInput & Record<string, unknown>, packet: UnifiedCrmContractPacketResult) {
  const user = requireSalesDocumentsUser(actor);
  const inferred: Record<string, string> = { BHPH: "bhph", LEASE_TO_OWN: "lease-to-own", DAILY_RENTAL: "daily-rental", VEHICLE_LOANER: "vehicle-loaner", TEST_DRIVE: "test-drive" };
  const pathway = text(raw.pathway) || inferred[text(raw.packetType)] || "retail-sale";
  const vehicle = raw.vehicle && typeof raw.vehicle === "object" ? raw.vehicle as Record<string, unknown> : {};
  const jacket = await createSalesDocumentJacket(user, { pathway, dealReference: text(raw.jacketReference) || packet.packetId, dealNumber: text(raw.dealNumber) || packet.packetNumber, customerName: text(raw.customerName) || "Customer not selected", customerId: raw.customerId, vehicleReference: text(raw.vehicleReference) || text(vehicle.vin) || text(vehicle.stockNumber) || [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || "Vehicle not assigned", vin: vehicle.vin, stockNumber: vehicle.stockNumber });
  const generationFingerprint = pathway === "lease-to-own" ? leaseGenerationFingerprint(raw) : undefined;
  for (const doc of packet.documents) await saveSalesDocument(user, jacket.id, { bytes: doc.contentBase64 ? Buffer.from(doc.contentBase64, "base64") : Buffer.from(doc.html), contentType: doc.contentType ?? "text/html", fileName: doc.downloadFileName, documentType: doc.formId, generated: true, generationFingerprint });
  const result = { ...packet, jacketId: jacket.id, salesDocumentsHref: `/sales-documents?jacketId=${encodeURIComponent(jacket.id)}` };
  await prisma.salesDocumentGeneratedPacket.create({ data: { id: packet.packetId, jacketId: jacket.id, payload: json(result) } });
  return result;
}

export async function readArchivedSalesPacket(actor: AuthenticatedUser | null, packetId: string) {
  requireSalesDocumentsUser(actor);
  const packet = await prisma.salesDocumentGeneratedPacket.findFirst({ where: { id: packetId, jacket: { organizationId: organization() } } });
  if (!packet) throw new SalesDocumentsError("Saved contract packet was not found.", 404);
  return packet.payload as unknown as UnifiedCrmContractPacketResult;
}

export async function readLatestSalesPacket(actor: AuthenticatedUser | null, params: URLSearchParams) {
  const user = requireSalesDocumentsUser(actor);
  const jacketId = text(params.get("jacketId")), reference = text(params.get("jacketReference")), pathway = text(params.get("pathway"));
  const draftId = text(params.get("draftId"));
  if (!jacketId && ((!reference && !draftId) || !isSalesDocumentPathway(pathway))) throw new SalesDocumentsError("Open the packet linked to this saved deal.");
  let references = reference ? [reference] : [];
  if (draftId && !jacketId) {
    const draft = await prisma.dealDeskDraft.findFirst({ where: { id: draftId, organizationId: organization(), ownerUserId: user.id, pathway }, select: { snapshot: true } });
    if (!draft) throw new SalesDocumentsError("This saved deal is not available to your account.", 404);
    references = Object.entries(metadata(metadata(draft.snapshot).references ?? null)).filter(([key]) => key === pathway || (key.startsWith("crm-next:document-jacket:") && key.includes(`:${pathway}:`))).flatMap(([, value]) => typeof value === "string" ? [value] : []);
    if (!references.length) return null;
  }
  const packet = await prisma.salesDocumentGeneratedPacket.findFirst({ where: { jacket: { organizationId: organization(), ...(jacketId ? { id: jacketId } : { dealReference: { in: references }, pathway }) } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  return packet ? packet.payload as unknown as UnifiedCrmContractPacketResult : null;
}
