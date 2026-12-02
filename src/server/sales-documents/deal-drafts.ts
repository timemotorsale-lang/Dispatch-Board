import { persistDealContext } from "@/server/deal-continuity/service";
import { dealCustomer, dealOrganization } from "@/server/deal-continuity/identities";
import { legacyRentalReturnWithoutCompletion } from "@/server/deal-continuity/custody-selection";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { isSalesDocumentPathway } from "@/lib/sales-document-pathways";
import { hasSavedDealCorrection, isDealCorrectionPending, isDealUnwindPending, isSavedDealStatus } from "@/lib/saved-deal-status";
import { record } from "@/lib/deal-dashboard-enterprise";
import { requireOwnDealUser } from "@/server/deal-continuity/own-deal-access";
import { canChangeDealStatus, isManager } from "@/server/policies/access";
import { SalesDocumentsError } from "./domain";

const text = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 240) : "";
const hasSaleClaim = (snapshot: Prisma.JsonValue | undefined) => Boolean(snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) && snapshot["desk:soldVehicleId"]);
export function sanitizeDealDraftSnapshot(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeDealDraftSnapshot);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/ssn|itin|social.?security|routing.?number|bank.?account|credit.?card.?number|__proto__|^constructor$|^prototype$/i.test(key)).map(([key, item]) => [key, sanitizeDealDraftSnapshot(item)]));
}
function scope(actor: AuthenticatedUser | null) {
  const user = requireOwnDealUser(actor);
  return { organizationId: resolveDocumentStorageRuntimeFromEnv().organizationId, ownerUserId: user.id };
}

export async function listDealDrafts(actor: AuthenticatedUser | null, customerId = "") {
  return prisma.dealDeskDraft.findMany({ where: { ...scope(actor), ...(customerId ? { customerId } : {}) }, select: { id: true, dealNumber: true, customerId: true, customerName: true, pathway: true, vehicleReference: true, status: true, updatedAt: true, revision: true }, orderBy: { updatedAt: "desc" }, take: 100 });
}

export async function listSavedDealLibrary(actor: AuthenticatedUser | null, params: URLSearchParams) {
  const access = scope(actor), search = text(params.get("search")), status = params.get("status") || "ALL", pathway = params.get("pathway") || "ALL";
  const page = Number(params.get("page") || 1);
  if (!Number.isInteger(page) || page < 1 || page > 100000) throw new SalesDocumentsError("Choose a valid saved-deals page.");
  if (status !== "ALL" && !isSavedDealStatus(status)) throw new SalesDocumentsError("Choose a valid deal status.");
  if (pathway !== "ALL" && !isSalesDocumentPathway(pathway)) throw new SalesDocumentsError("Choose a valid revenue path.");
  const base: Prisma.DealDeskDraftWhereInput = { ...access, ...(pathway !== "ALL" ? { pathway } : {}), ...(search ? { OR: [...["customerName", "vehicleReference", "id"].map((key) => ({ [key]: { contains: search, mode: "insensitive" } })), ...(/^\d+$/.test(search) && Number.isSafeInteger(Number(search)) && Number(search)<=2147483647 ? [{ dealNumber: Number(search) }] : [])] } : {}) };
  const where = { ...base, ...(status !== "ALL" ? { status } : {}) };
  const [items, total, groups] = await Promise.all([
    prisma.dealDeskDraft.findMany({ where, select: { id: true, dealNumber: true, customerId: true, customerName: true, pathway: true, vehicleReference: true, status: true, updatedAt: true, revision: true }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * 25, take: 25 }),
    prisma.dealDeskDraft.count({ where }),
    prisma.dealDeskDraft.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
  ]);
  return { items, total, page, pages: Math.max(1, Math.ceil(total / 25)), counts: Object.fromEntries(groups.map((group) => [group.status, group._count._all])) };
}

export async function readDealDeskDraft(actor: AuthenticatedUser | null, id: string, rentalActionOnly = false, database: Prisma.TransactionClient = prisma) {
  const access = scope(actor);
  const draft = await database.dealDeskDraft.findFirst({ where: { ...access, id } });
  if (!draft && rentalActionOnly && isManager(actor)) {
    const assignment = await database.dealDeskDraft.findFirst({
      where: { id, organizationId: access.organizationId, pathway: { in: ["daily-rental", "vehicle-loaner"] } },
      select: { id: true, dealNumber: true, pathway: true, customerName: true, vehicleReference: true, status: true, revision: true, updatedAt: true }
    });
    if (assignment) return { ...assignment, snapshot: {}, rentalActionOnly: true };
  }
  if (!draft) throw new SalesDocumentsError("Saved deal draft was not found.", 404);
  return draft;
}

export async function archiveDuplicateDealDraft(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  if (!canChangeDealStatus(requireOwnDealUser(actor))) throw new SalesDocumentsError("A General Manager has turned off your deal status changes.", 403);
  const access = scope(actor), id = text(raw.id);
  if (!id || !Number.isInteger(raw.revision) || Number(raw.revision) < 0) throw new SalesDocumentsError("Refresh the deals list before archiving.", 409);
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${dealOrganization() + ":deal-context:" + id}, 0))`;
    const current = await db.dealDeskDraft.findFirst({ where: { ...access, id } });
    if (!current) throw new SalesDocumentsError("Saved deal draft was not found.", 404);
    if (current.status === "ARCHIVED") return { id, status: "ARCHIVED" };
    if (hasSaleClaim(current.snapshot) || isDealCorrectionPending(current.status, current.statusHistory) || isDealUnwindPending(current.status, current.statusHistory)) throw new SalesDocumentsError("Resolve the recorded sale through the sales unwind workflow before archiving this draft.", 409);
    if (!["IN_PROGRESS", "PENDING"].includes(current.status)) throw new SalesDocumentsError("Only working or pending duplicate drafts can be archived here.", 409);
    if (await db.vehicleUseBooking.count({ where: { contextId: id, OR: [{ status: { in: ["RESERVED", "CHECKED_OUT", "RETURNED_REVIEW"] } }, legacyRentalReturnWithoutCompletion] } })) throw new SalesDocumentsError("Resolve the active vehicle assignment or pending return review before archiving this deal.", 409);
    const history = Array.isArray(current.statusHistory) ? current.statusHistory : [];
    const updated = await db.dealDeskDraft.updateMany({ where: { ...access, id, revision: Number(raw.revision), status: current.status }, data: { status: "ARCHIVED", revision: { increment: 1 }, statusHistory: [...history, { from: current.status, to: "ARCHIVED", actorId: access.ownerUserId, at: new Date().toISOString(), reason: "Duplicate deal archived" }] as Prisma.InputJsonValue } });
    if (updated.count !== 1) throw new SalesDocumentsError("This deal changed in another window. Refresh the list and review it before archiving.", 409);
    return { id, status: "ARCHIVED" };
  });
}

export async function saveDealDeskDraft(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  const access = scope(actor), id = text(raw.id), pathway = text(raw.pathway);
  if (raw.status !== undefined && !isSavedDealStatus(raw.status)) throw new SalesDocumentsError("Choose a valid deal status.");
  if (!/^[a-zA-Z0-9-]{8,100}$/.test(id) || !isSalesDocumentPathway(pathway)) throw new SalesDocumentsError("Choose a valid deal draft and revenue path.");
  if (!Number.isInteger(raw.revision) || Number(raw.revision) < 0) throw new SalesDocumentsError("Refresh the draft before saving.", 409);
  if (!raw.snapshot || typeof raw.snapshot !== "object" || Array.isArray(raw.snapshot)) throw new SalesDocumentsError("Draft details are invalid.");
  const serialized = JSON.stringify(raw.snapshot);
  if (Buffer.byteLength(serialized) > 512 * 1024) throw new SalesDocumentsError("This draft is too large. Store documents in Sales Documents, then save the draft.", 413);
  const snapshot = sanitizeDealDraftSnapshot(JSON.parse(serialized)) as Prisma.InputJsonValue;
  const data = { snapshot, pathway, customerId: text(raw.customerId) || null, customerName: text(raw.customerName) || "Customer not selected", vehicleReference: text(raw.vehicleReference) };
  return prisma.$transaction(async (db) => {
    const rental = ["daily-rental", "vehicle-loaner"].includes(pathway);
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${dealOrganization() + ":deal-context:" + id}, 0))`;
    const identity = (snapshot as Record<string, unknown>)["desk:identity"] as Record<string, unknown> | undefined;
    if (identity?.customerId && data.customerId) data.customerName = (await dealCustomer(actor, data.customerId, db)).name;
    const current = await db.dealDeskDraft.findUnique({ where: { id } });
    const status = raw.status === undefined ? current?.status ?? "IN_PROGRESS" : raw.status as string;
    if (status !== (current?.status ?? "IN_PROGRESS") && !canChangeDealStatus(actor)) throw new SalesDocumentsError("A General Manager has turned off your deal status changes. Save your edits without changing status.", 403);
    if (status !== current?.status && ["SOLD", "COMPLETED"].includes(status)) throw new SalesDocumentsError("Use the sales or completion workflow to record this transition.", 409);
    const correctionPending = Boolean(current && isDealCorrectionPending(current.status, current.statusHistory));
    if (current && (current.status === "SOLD" || hasSaleClaim(current.snapshot) || correctionPending) && status !== current.status) throw new SalesDocumentsError("Use the deal status actions to change a recorded sale.", 409);
    if (rental && status !== (current?.status ?? "IN_PROGRESS")) throw new SalesDocumentsError("Use the rental or loaner workflow actions to change its status.", 409);
    if (rental && current?.status === "CANCELLED") throw new SalesDocumentsError("This assignment was cancelled. Start a new rental or loaner to continue.", 409);
    const contextOptions = { allowVehicleOnlyDraft: status === "IN_PROGRESS" };
    const history = Array.isArray(current?.statusHistory) ? current.statusHistory : [];
    const statusData = { status, ...(!current || current.status !== status ? { statusHistory: [...history, { from: current?.status ?? null, to: status, actorId: access.ownerUserId, at: new Date().toISOString() }] as Prisma.InputJsonValue } : {}) };
    if (!current) {
      if (raw.revision !== 0) throw new SalesDocumentsError("Saved draft was not found. Refresh before continuing.", 409);
      const created = await db.dealDeskDraft.create({ data: { id, ...access, ...data, ...statusData } });
      await persistDealContext(actor, db, id, data.customerId, snapshot as Record<string, unknown>, contextOptions);
      return created;
    }
    if (current.organizationId !== access.organizationId || current.ownerUserId !== access.ownerUserId) throw new SalesDocumentsError("Saved deal draft was not found.", 404);
    if (isDealUnwindPending(current.status, current.statusHistory)) throw new SalesDocumentsError("A manager is reviewing the unwind. The deal is read-only during review.", 409);
    const savedSnapshot = current.snapshot && typeof current.snapshot === "object" && !Array.isArray(current.snapshot) ? current.snapshot : {};
    const savedJackets = savedSnapshot.jackets && typeof savedSnapshot.jackets === "object" && !Array.isArray(savedSnapshot.jackets) ? savedSnapshot.jackets : {};
    const savedReferences = savedSnapshot.references && typeof savedSnapshot.references === "object" && !Array.isArray(savedSnapshot.references) ? savedSnapshot.references : {};
    const savedJacket = savedJackets[current.pathway], savedReference = savedReferences[current.pathway];
    if (correctionPending) {
      const previous = record(savedSnapshot["desk:identity"]);
      const next = record(record(snapshot)["desk:identity"]);
      const factsKey = `${current.pathway}:vehicleFacts`;
      const previousFacts = record(savedSnapshot[factsKey]);
      const nextFacts = record(record(snapshot)[factsKey]);
      const matchesIdentifier = (key: string) => text(previousFacts[key]).toUpperCase() === text(nextFacts[key]).toUpperCase();
      if (current.customerId !== data.customerId || (!current.customerId && current.customerName.trim() !== data.customerName)
        || current.vehicleReference.trim() !== data.vehicleReference || previous.vehicleId !== next.vehicleId
        || !matchesIdentifier("vin") || !matchesIdentifier("stockNumber") || record(record(snapshot).jackets)[current.pathway] !== savedJacket) {
        throw new SalesDocumentsError("Keep the original customer, vehicle and packet on this correction. Ask a manager to review an unwind if the agreement itself needs to be replaced.", 422);
      }
      data.snapshot = { ...record(snapshot), references: savedReferences, jackets: savedJackets } as Prisma.InputJsonValue;
    }
    if (rental && typeof savedJacket === "string") {
      const nextJackets = (snapshot as Record<string, unknown>).jackets as Record<string, unknown> | undefined;
      if (nextJackets?.[current.pathway] !== savedJacket && await db.salesDocumentJacket.findFirst({ where: {
        id: savedJacket, organizationId: access.organizationId, pathway: current.pathway, versions: { some: { phase: "CHECKOUT" } }
      }, select: { id: true } })) throw new SalesDocumentsError("Keep the finalized checkout packet linked to this assignment. Review its documents before continuing.", 409);
    }
    if (typeof savedJacket === "string" || typeof savedReference === "string") {
      const preserved = await db.salesDocumentJacket.findFirst({ where: { organizationId: access.organizationId, pathway: current.pathway, ...(typeof savedJacket === "string" ? { id: savedJacket } : { dealReference: savedReference as string }), state: { in: ["CLOSED", "DELIVERED_FUNDING_PENDING", "UNWIND_PENDING"] } }, select: { id: true } });
      if (preserved) throw new SalesDocumentsError("This deal has preserved final paperwork or a pending unwind review. A manager must reopen finalized deals for corrections from the Deals list.", 409);
    }
    const previousIdentity = current.snapshot && typeof current.snapshot === "object" && !Array.isArray(current.snapshot) ? current.snapshot["desk:identity"] : null;
    if (previousIdentity && typeof previousIdentity === "object" && !Array.isArray(previousIdentity) && previousIdentity.customerId && !identity?.customerId) throw new SalesDocumentsError("Keep the shared customer link when saving this deal. Use the selector to change customer through a separate deal.");
    if (current.pathway !== pathway && await db.vehicleUseBooking.count({ where: { contextId: id, status: { in: ["RESERVED", "CHECKED_OUT"] } } })) throw new SalesDocumentsError("Return or cancel the active vehicle assignment before changing its deal path.", 409);
    if (current.pathway && current.pathway !== pathway) throw new SalesDocumentsError("Use Change revenue pathway to update this saved deal with a reason and preserved history.", 409);
    const correctionSave = correctionPending && !hasSavedDealCorrection(history)
      ? { statusHistory: [...history, { from: status, to: status, action: "CORRECTIONS_SAVED", actorId: access.ownerUserId, at: new Date().toISOString() }] as Prisma.InputJsonValue }
      : {};
    const updated = await db.dealDeskDraft.updateMany({ where: { id, ...access, revision: Number(raw.revision) }, data: { ...data, ...statusData, ...correctionSave, revision: { increment: 1 } } });
    if (updated.count !== 1) throw new SalesDocumentsError("This draft was changed in another window. Reopen the saved draft before continuing; your current entries have not been replaced.", 409);
    await persistDealContext(actor, db, id, data.customerId, snapshot as Record<string, unknown>, contextOptions);
    return db.dealDeskDraft.findUniqueOrThrow({ where: { id } });
  });
}
