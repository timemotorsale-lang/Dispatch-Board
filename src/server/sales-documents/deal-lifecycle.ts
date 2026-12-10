import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { createSalesDocumentJacket, requireSalesDocumentsUser, updateSalesDocumentJacket } from "./service";
import { requireOwnDealUser } from "@/server/deal-continuity/own-deal-access";
import { SalesDocumentsError } from "./domain";
import { dealGroup } from "@/lib/deal-dashboard";
import { canManageDeals } from "./dashboard-operations";
import { vehicleCustodyBlocker } from "@/server/deal-continuity/custody-error";
import { resolveSoldPaperworkPacket } from "./sold-paperwork-packet";
import { hasSavedDealCorrection, isDealCorrectionPending, isDealUnwindPending } from "@/lib/saved-deal-status";
import { canChangeDealStatus } from "@/server/policies/access";
import { validDealBusinessDate } from "@/lib/deal-date-corrections";
import { readDealDates } from "./deal-dates";

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export async function manageDealLifecycle(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  const action = String(raw.action || "");
  if (!["MARK_SOLD", "PREPARE_PAPERWORK", "FINISH", "REOPEN", "MOVE_PENDING", "REQUEST_UNWIND", "CORRECT_DEAL_DATE", "CHECK_AFTER_SALE_THANK_YOU"].includes(action)) throw new SalesDocumentsError("Choose a supported deal action.");
  const user = requireOwnDealUser(actor);
  if (!["PREPARE_PAPERWORK", "CHECK_AFTER_SALE_THANK_YOU"].includes(action) && !canChangeDealStatus(user)) throw new SalesDocumentsError("A General Manager has turned off your deal status changes. You can still open and edit your assigned deal.", 403);
  if (["REOPEN", "REQUEST_UNWIND"].includes(action)) requireSalesDocumentsUser(user, true);
  if (action === "REQUEST_UNWIND" && !canManageDeals(user)) throw new SalesDocumentsError("A deal manager must start unwind review.", 403);
  if (typeof raw.id !== "string" || !Number.isInteger(raw.revision)) throw new SalesDocumentsError("Refresh this deal before continuing.", 409);
  const organizationId = resolveDocumentStorageRuntimeFromEnv().organizationId;
  const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 1000) : "";
  if (["REOPEN", "MOVE_PENDING", "REQUEST_UNWIND"].includes(action) && !note) throw new SalesDocumentsError("Enter a reason. The original signed packet will remain preserved.");
  if (action === "MOVE_PENDING" && raw.confirmed !== true) throw new SalesDocumentsError("Confirm that you want to move this deal to Pending.");
  if (action === "REQUEST_UNWIND" && raw.confirmed !== true) throw new SalesDocumentsError("Confirm that this deal should go to unwind review.");
  return prisma.$transaction(async database => {
    const draft = await database.dealDeskDraft.findFirst({ where: { id: raw.id as string, organizationId, ...(!canManageDeals(user) ? { ownerUserId: user.id } : {}) } });
    if (!draft) throw new SalesDocumentsError("This deal is not available to your account.", 404);
    if (!["SALES", "LEASING"].includes(dealGroup(draft.pathway))) throw new SalesDocumentsError("Use the return or completion workflow for this revenue pathway.");
    const snapshot = object(draft.snapshot), jacketIds = object(snapshot.jackets), references = Object.values(object(snapshot.references));
    const linkedId = typeof raw.jacketId === "string" && raw.jacketId ? raw.jacketId : jacketIds[draft.pathway];
    if (action === "FINISH" && draft.status !== "SOLD") throw new SalesDocumentsError("Mark this deal sold first. Finalize its paperwork separately afterward.", 409);
    const correctionPending = isDealCorrectionPending(draft.status, draft.statusHistory);
    if (isDealUnwindPending(draft.status, draft.statusHistory) && action !== "REQUEST_UNWIND") {
      throw new SalesDocumentsError("An unwind review is pending. No refund or funds reversal has been confirmed.", 409);
    }
    const checkPaperworkIdentity = ["PREPARE_PAPERWORK", "FINISH", "MOVE_PENDING", "REQUEST_UNWIND", "CORRECT_DEAL_DATE", "CHECK_AFTER_SALE_THANK_YOU"].includes(action) || (action === "MARK_SOLD" && correctionPending);
    const jacket = checkPaperworkIdentity
      ? await resolveSoldPaperworkPacket(database, organizationId, draft, typeof raw.jacketId === "string" ? raw.jacketId : undefined)
      : linkedId || references.length ? await database.salesDocumentJacket.findFirst({ where: { organizationId, pathway: draft.pathway, ...(typeof linkedId === "string" ? { id: linkedId } : { dealReference: { in: references.filter((value): value is string => typeof value === "string") } }) }, include: { versions: { orderBy: { version: "asc" }, select: { disposition: true, finalizedAt: true } } } }) : null;
    if (!checkPaperworkIdentity && jacket && ((jacketIds[draft.pathway] !== jacket.id && !references.includes(jacket.dealReference)) || (draft.customerId && jacket.customerId !== draft.customerId))) throw new SalesDocumentsError("Open the packet linked to this existing deal.", 409);
    if (["ARCHIVED", "CANCELLED", "LOST"].includes(draft.status)) throw new SalesDocumentsError("This deal is inactive. Review its history before making lifecycle changes.", 409);
    if (jacket?.state === "UNWIND_PENDING" && action !== "REQUEST_UNWIND") throw new SalesDocumentsError("An unwind review is pending. No refund or funds reversal has been confirmed.", 409);
    if (action === "MARK_SOLD" && draft.status === "SOLD") return { id: draft.id, jacketId: jacket?.id ?? null, revision: draft.revision, status: draft.status, state: jacket?.state ?? null };
    if (action === "PREPARE_PAPERWORK" && jacket && jacketIds[draft.pathway] === jacket.id) return { id: draft.id, jacketId: jacket.id, revision: draft.revision, status: draft.status, state: jacket.state };
    if ((action === "FINISH" && jacket?.state === "CLOSED" && jacketIds[draft.pathway] === jacket.id) || (action === "REQUEST_UNWIND" && jacket?.state === "UNWIND_PENDING")) return { id: draft.id, jacketId: jacket.id, revision: draft.revision, status: draft.status, state: jacket.state };
    if (draft.revision !== raw.revision) throw new SalesDocumentsError("This deal changed in another window. Refresh this panel before continuing.", 409);
    if (action === "CHECK_AFTER_SALE_THANK_YOU") {
      requireSalesDocumentsUser(user);
      if (draft.status !== "SOLD" || !jacket || typeof raw.checked !== "boolean") throw new SalesDocumentsError("Open the paperwork checklist on a sold deal first.", 409);
      const changed = await database.dealDeskDraft.updateMany({ where: { id: draft.id, organizationId, status: "SOLD", revision: draft.revision }, data: { revision: { increment: 1 } } });
      if (changed.count !== 1) throw new SalesDocumentsError("This deal changed. Reload before checking off the follow-up.", 409);
      await database.documentLibraryAuditEvent.create({ data: { organizationId, subjectType: "DEAL", subjectId: draft.id,
        action: "AFTER_SALE_THANK_YOU_CHECKED", note: raw.checked ? "Staff confirmed a thank-you was sent outside this checklist." : "Staff reopened the thank-you task.",
        actorUserId: user.id, idempotencyKey: randomUUID(), metadata: { checked: raw.checked } } });
      return { id: draft.id, revision: draft.revision + 1, checked: raw.checked };
    }
    if (action === "CORRECT_DEAL_DATE") {
      requireSalesDocumentsUser(user);
      const field = raw.field;
      if ((field !== "SOLD" && field !== "DELIVERY") || !validDealBusinessDate(raw.businessDate) || !note || raw.confirmed !== true) {
        throw new SalesDocumentsError("Choose a valid date that is not in the future, enter a reason, and confirm the correction.");
      }
      if (draft.status !== "SOLD" && !correctionPending) throw new SalesDocumentsError("Dates can only be corrected on a recorded sale.", 409);
      const dates = await readDealDates(database, organizationId, draft.statusHistory, jacket);
      const previousDate = field === "SOLD" ? dates.sold : dates.delivery;
      if (!previousDate) throw new SalesDocumentsError(field === "DELIVERY" ? "Delivery has not been verified. A manager must record delivery before its date can be corrected." : "There is no recorded sold date to correct.", 409);
      if (previousDate !== raw.previousDate) throw new SalesDocumentsError("The recorded date changed. Reload this deal before confirming.", 409);
      if (previousDate === raw.businessDate) throw new SalesDocumentsError("Choose a date different from the recorded date.");
      const history = Array.isArray(draft.statusHistory) ? draft.statusHistory : [];
      const changed = await database.dealDeskDraft.updateMany({
        where: { id: draft.id, organizationId, ownerUserId: draft.ownerUserId, revision: draft.revision },
        data: { revision: { increment: 1 }, statusHistory: [...history, { action, from: draft.status, to: draft.status, field, previousDate, businessDate: raw.businessDate, actorId: user.id, actorName: user.name, note, reason: note, at: new Date().toISOString() }] as Prisma.InputJsonValue },
      });
      if (!changed.count) throw new SalesDocumentsError("This deal changed. Reload before confirming.", 409);
      return { id: draft.id, revision: draft.revision + 1, status: draft.status, field, businessDate: raw.businessDate };
    }
    if (action === "MOVE_PENDING") {
      requireSalesDocumentsUser(user);
      if (draft.status !== "SOLD") throw new SalesDocumentsError("Only a sold deal can be moved to Pending for corrections.", 409);
      if (jacket && jacket.revision !== raw.jacketRevision) throw new SalesDocumentsError("The paperwork changed in another window. Refresh before continuing.", 409);
      const reopen = jacket && ["CLOSED", "DELIVERED_FUNDING_PENDING"].includes(jacket.state);
      const currentRevision = { id: draft.id, organizationId, ownerUserId: draft.ownerUserId, revision: draft.revision, status: "SOLD" };
      let correctionSnapshot = snapshot;
      if (typeof snapshot["desk:soldVehicleId"] !== "string" || !snapshot["desk:soldVehicleId"]) {
        // Older sold drafts may predate the inventory claim. Force the existing
        // sale trigger to resolve it while still Sold, before moving to Pending.
        const refreshed = await database.dealDeskDraft.updateMany({
          where: currentRevision, data: { snapshot: { ...snapshot, "desk:soldVehicleId": null } as Prisma.InputJsonValue },
        });
        if (refreshed.count !== 1) throw new SalesDocumentsError("This deal changed in another window. Refresh this panel before continuing.", 409);
        correctionSnapshot = object((await database.dealDeskDraft.findFirst({ where: currentRevision }))?.snapshot);
        if (typeof correctionSnapshot["desk:soldVehicleId"] !== "string" || !correctionSnapshot["desk:soldVehicleId"]) {
          throw new SalesDocumentsError("Ask a manager to verify the original vehicle in inventory before moving this older sale to Pending. The sale is still marked Sold.", 409);
        }
      }
      const history = Array.isArray(draft.statusHistory) ? draft.statusHistory : [];
      const original = history.map(object).find(event => event.to === "SOLD");
      const at = new Date().toISOString();
      const effectiveAt = original?.effectiveAt || original?.at || jacket?.versions[0]?.finalizedAt.toISOString() || at;
      const changed = await database.dealDeskDraft.updateMany({
        where: currentRevision,
        data: { status: "PENDING", revision: { increment: 1 }, statusHistory: [...history, { from: "SOLD", to: "PENDING", action, actorId: user.id, actorName: user.name, at, effectiveAt, reason: note }] as Prisma.InputJsonValue,
          ...(jacket && jacketIds[draft.pathway] !== jacket.id ? { snapshot: { ...correctionSnapshot, jackets: { ...jacketIds, [draft.pathway]: jacket.id } } as Prisma.InputJsonValue } : {}) }
      });
      if (changed.count !== 1) throw new SalesDocumentsError("This deal changed in another window. Refresh this panel before continuing.", 409);
      // Lock the packet second, in the same order as finalization.
      if (jacket) {
        if (reopen) await updateSalesDocumentJacket(user, jacket.id, { action: "ADDENDUM", revision: jacket.revision, note }, database, "deal-correction");
        else await updateSalesDocumentJacket(user, jacket.id, { action: "NOTE", revision: jacket.revision, note: `Moved to Pending for corrections. ${note}` }, database);
      }
      return { id: draft.id, jacketId: jacket?.id ?? null, revision: draft.revision + 1, status: "PENDING", state: reopen ? "WORKING" : jacket?.state ?? null };
    }
    if (action === "MARK_SOLD" && correctionPending) {
      if (!hasSavedDealCorrection(draft.statusHistory)) throw new SalesDocumentsError("Edit this deal and save the corrected details before marking it Sold.", 409);
      if (raw.confirmed !== true) throw new SalesDocumentsError("Confirm that the saved corrections are ready and the deal should be marked Sold.");
      if (jacket && jacket.state !== "WORKING") throw new SalesDocumentsError("The linked paperwork is no longer open for corrections. Ask a manager to review the deal.", 409);
    }
    const createOnFinish = action === "FINISH" && !jacket && raw.jacketId == null && raw.disposition !== "DELIVERED_FUNDING_PENDING";
    if (["MARK_SOLD", "PREPARE_PAPERWORK"].includes(action) || createOnFinish) {
      if (object(snapshot["desk:identity"]).vehicleId && !draft.customerId) throw new SalesDocumentsError("Link a shared CRM customer to this draft before marking it sold or preparing paperwork.");
      if (!draft.customerName?.trim() || /^(Customer not selected|Customer not captured)$/i.test(draft.customerName.trim()) || !draft.vehicleReference?.trim() || draft.vehicleReference === "Vehicle not assigned") throw new SalesDocumentsError("Select the customer and vehicle on this existing deal first. Signed paperwork can be added after it is sold.");
      if (action === "PREPARE_PAPERWORK" && draft.status !== "SOLD") throw new SalesDocumentsError("Mark this deal sold first, then complete its paperwork.", 409);
      const history = Array.isArray(draft.statusHistory) ? draft.statusHistory : [], at = new Date().toISOString();
      const originalSale = correctionPending ? history.map(object).find(event => event.to === "SOLD" || event.action === "MOVE_PENDING") : undefined;
      const soldEffectiveAt = originalSale?.effectiveAt || originalSale?.at || jacket?.versions.find(version => version.disposition === "CLOSED")?.finalizedAt.toISOString() || at;
      const changed = await database.dealDeskDraft.updateMany({ where: { id: draft.id, organizationId, ownerUserId: draft.ownerUserId, revision: Number(raw.revision) }, data: { ...(action === "MARK_SOLD" ? { status: "SOLD" } : {}), revision: { increment: 1 }, statusHistory: [...history, { from: draft.status, to: action === "MARK_SOLD" ? "SOLD" : draft.status, action, actorId: user.id, actorName: user.name, at, effectiveAt: action === "MARK_SOLD" ? soldEffectiveAt : at, reason: note || (action === "MARK_SOLD" ? "Deal marked sold. Paperwork remains a separate follow-up; no funding or document completion is implied." : createOnFinish ? "Completed the recorded sale. Funding, delivery and title verification remain separate." : "Prepared paperwork checklist on the existing sold deal.") }] as Prisma.InputJsonValue } });
      if (changed.count !== 1) throw new SalesDocumentsError("This deal changed in another window. Refresh this panel before continuing.", 409);
      if (action === "MARK_SOLD") {
        if (correctionPending) {
          const updated = await database.dealDeskDraft.findFirst({ where: { id: draft.id, organizationId }, select: { snapshot: true } });
          const originalVehicle = snapshot["desk:soldVehicleId"];
          if (typeof originalVehicle !== "string" || !originalVehicle || object(updated?.snapshot)["desk:soldVehicleId"] !== originalVehicle) {
            throw new SalesDocumentsError("The inventory match no longer identifies the original vehicle. Ask a manager to verify it before marking this deal Sold.", 409);
          }
        }
        return { id: draft.id, jacketId: jacket?.id ?? null, revision: draft.revision + 1, status: "SOLD", state: jacket?.state ?? null };
      }
      const form = object(snapshot["desk:form"]), facts = object(snapshot[`${draft.pathway}:vehicleFacts`]);
      const key = `crm-next:document-jacket:${String(form.customerId || "")}:${draft.pathway}:${String(form.vehicle || "").trim()}`;
      const reference = jacket?.dealReference || draft.id;
      const packet = jacket || await createSalesDocumentJacket(user, { pathway: draft.pathway, dealReference: reference, dealNumber: String(draft.dealNumber), customerId: draft.customerId, customerName: draft.customerName, vehicleReference: draft.vehicleReference, vin: facts.vin, stockNumber: facts.stockNumber }, database);
      await database.dealDeskDraft.update({ where: { id: draft.id }, data: { snapshot: { ...snapshot, jackets: { ...jacketIds, [draft.pathway]: packet.id }, references: { ...object(snapshot.references), [key]: reference } } as Prisma.InputJsonValue } });
      if (createOnFinish) {
        const completed = await updateSalesDocumentJacket(user, packet.id, { action: "FINALIZE", revision: packet.revision }, database, "recorded-sale");
        return { id: draft.id, jacketId: packet.id, revision: draft.revision + 1, status: draft.status, state: completed.state };
      }
      return { id: draft.id, jacketId: packet.id, revision: draft.revision + 1, status: draft.status, state: packet.state };
    }
    if (!jacket || typeof raw.jacketId !== "string" || !Number.isInteger(raw.jacketRevision)) throw new SalesDocumentsError("Open this deal's paperwork checklist before finalizing documents.", 409);
    if (draft.revision !== raw.revision || jacket.revision !== raw.jacketRevision) throw new SalesDocumentsError("This deal changed in another window. Refresh this panel before continuing.", 409);
    if (jacket.state === "UNWIND_PENDING") throw new SalesDocumentsError("An unwind review is pending. No refund or funds reversal has been confirmed.", 409);
    if (action === "REOPEN" && !["CLOSED", "DELIVERED_FUNDING_PENDING"].includes(jacket.state)) throw new SalesDocumentsError("Only finalized deals can be reopened for corrections.", 409);
    const status = action === "REQUEST_UNWIND" ? "PENDING" : draft.status;
    const history = Array.isArray(draft.statusHistory) ? draft.statusHistory : [];
    const at = new Date().toISOString();
    const firstClosed = jacket.versions.find(version => version.disposition === "CLOSED")?.finalizedAt.toISOString();
    const recoveredLink = ["FINISH", "REQUEST_UNWIND"].includes(action) && jacketIds[draft.pathway] !== jacket.id
      ? { snapshot: { ...snapshot, jackets: { ...jacketIds, [draft.pathway]: jacket.id } } as Prisma.InputJsonValue }
      : {};
    const changed = await database.dealDeskDraft.updateMany({ where: { id: draft.id, organizationId, ownerUserId: draft.ownerUserId, revision: Number(raw.revision) }, data: { ...recoveredLink, status, revision: { increment: 1 }, statusHistory: [...history, { from: draft.status, to: status, action, actorId: user.id, actorName: user.name, at, effectiveAt: action === "FINISH" ? firstClosed || at : at, reason: note || (raw.disposition === "DELIVERED_FUNDING_PENDING" ? "Recorded delivery with funding pending." : "Completed the recorded sale. Funding, delivery and title verification remain separate.") }] as Prisma.InputJsonValue } });
    if (changed.count !== 1) throw new SalesDocumentsError("This deal changed in another window. Refresh this panel before continuing.", 409);
    let state = jacket.state;
    if (action !== "FINISH" || jacket.state !== "CLOSED") {
      const result = await updateSalesDocumentJacket(user, jacket.id, { action: action === "FINISH" ? "FINALIZE" : action === "REOPEN" ? "ADDENDUM" : "REQUEST_UNWIND", revision: raw.jacketRevision, note, ...(action === "FINISH" ? { disposition: raw.disposition } : {}) }, database, action === "FINISH" ? "recorded-sale" : action === "REQUEST_UNWIND" ? "deal-unwind" : undefined);
      state = result.state;
    }
    return { id: draft.id, jacketId: jacket.id, revision: draft.revision + 1, status, state };
  }, { timeout: 30000 }).catch((error: unknown) => {
    const blocker = vehicleCustodyBlocker(error);
    if (blocker) throw new SalesDocumentsError(blocker, 409);
    throw error;
  });
}
