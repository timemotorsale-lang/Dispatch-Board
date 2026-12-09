import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { Prisma } from "@prisma/client";
import { cashCents, cashSaleAmountError, cashSaleFacts, cashSaleTotals } from "@/lib/cash-retail-sale";
import { record } from "@/lib/deal-dashboard-enterprise";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { dealCustomerReadScope, dealDocumentOrganization } from "@/server/deal-continuity/identities";
import { canUseOwnDeals } from "@/server/policies/access";
import { SalesDocumentsError } from "@/server/sales-documents/domain";
import { resolveSoldPaperworkPacket } from "@/server/sales-documents/sold-paperwork-packet";
import { getRetailDmsAccess } from "./access";
import { resolveRetailSharedCashParticipants } from "./pilot-policy";

const termKeys = ["sellingPrice", "accessories", "rebate", "tradeAllowance", "tradePayoff", "docFee", "registrationFee"] as const;
export type CashTermKey = typeof termKeys[number];
type Fields = Record<CashTermKey, string>;
type Database = Prisma.TransactionClient;
const factsKey = "retail-sale:cashSaleFacts";

export async function getRetailSharedCashDraftIds(actor: AuthenticatedUser, database: Database = prisma, draftId?: string) {
  if (process.env.RETAIL_DMS_SHARED_CASH_TERMS !== "on" || !canUseOwnDeals(actor) || !resolveCrmNextAccess(actor, { ownDeals: true }).allowed) return [];
  const scope = await getRetailDmsAccess(actor);
  const participants = resolveRetailSharedCashParticipants({
    RETAIL_DMS_USER_IDS: process.env.RETAIL_DMS_USER_IDS,
    RETAIL_DMS_SHARED_CASH_USER_IDS: process.env.RETAIL_DMS_SHARED_CASH_USER_IDS
  });
  if (!scope || !participants?.includes(actor.id)) return [];
  const customerScope = await dealCustomerReadScope(actor, database);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Chicago" }).format(new Date());
  const found = await database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT d.id FROM "DealDeskDraft" d
    JOIN "DealWorkflowContext" c ON c."draftId" = d.id AND c."customerId" = d."customerId"
    JOIN "InventoryUnit" u ON u.id = c."inventoryUnitId" AND u."vehicleId" = c."vehicleId" AND u."organizationId" = c."organizationId"
    JOIN "Customer" b ON b.id = c."customerId" AND b."organizationId" = c."organizationId"
    WHERE d."organizationId" = ${dealDocumentOrganization()} AND c."organizationId" = ${scope.organizationId}
      AND u."locationId" = ${scope.locationId} AND b.status = 'ACTIVE' AND b."mergedIntoCustomerId" IS NULL
      AND d."ownerUserId" IN (${Prisma.join(participants)}) AND d.pathway = 'retail-sale'
      AND d.snapshot ->> 'desk:selectedPresetId' = 'retail-cash-one-pay'
      AND d.snapshot -> 'desk:identity' ->> 'customerId' = c."customerId"
      AND d.snapshot -> 'desk:identity' ->> 'vehicleId' = c."vehicleId"
      AND (SELECT count(DISTINCT a."userId") FROM "UserLocationAccess" a
           JOIN "User" p ON p.id = a."userId" AND p."isActive" AND NOT p."dealsRestricted"
           WHERE a."locationId" = u."locationId" AND a."userId" IN (${Prisma.join(participants)})
             AND a."validFrom" <= ${today}::date AND (a."validTo" IS NULL OR a."validTo" >= ${today}::date)) = 2
      ${customerScope.kind === "OWNER" ? Prisma.sql`AND b."ownerUserId" = ${customerScope.ownerUserId}` : Prisma.empty}
      ${draftId === undefined ? Prisma.empty : Prisma.sql`AND d.id = ${draftId}`}
  `);
  return found.map(row => row.id);
}

async function getTerms(actor: AuthenticatedUser, draftId: string, db: Database) {
  if (!(await getRetailSharedCashDraftIds(actor, db, draftId)).length) return null;
  const draft = await db.dealDeskDraft.findUniqueOrThrow({ where: { id: draftId }, include: {
    continuity: { select: { inventoryUnit: { select: { closedAt: true, lifecycleStage: true, retailCompletion: { select: { stage: true } } } } } }
  } });
  const snapshot = record(draft.snapshot);
  const facts = cashSaleFacts(snapshot[factsKey]);
  const amount = record(snapshot["desk:form"]).amount;
  const fields = Object.fromEntries(termKeys.map(key => [key, key === "sellingPrice" ? typeof amount === "string" ? amount : "" : facts[key]])) as Fields;
  let reason: string | null = null;
  let workingPacket: { id: string; revision: number } | null = null;
  const unit = draft.continuity?.inventoryUnit;
  const stage = unit?.retailCompletion?.stage;
  if (process.env.RETAIL_DMS_SHARED_CASH_TERMS !== "on") reason = "Shared cash editing is disabled for this pilot.";
  else if (draft.status !== "IN_PROGRESS" || unit?.closedAt || (unit && ["SOLD", "DELIVERED", "WHOLESALED_OR_OTHER_DISPOSITION"].includes(unit.lifecycleStage)) || snapshot["desk:soldVehicleId"] || (stage && !["AVAILABLE_FOR_SALE", "RESERVED_DEAL_PENDING"].includes(stage))) {
    reason = "The sale or release has advanced. Open the source correction workflow.";
  } else {
    const packet = await resolveSoldPaperworkPacket(db, draft.organizationId, draft);
    if (packet) {
      workingPacket = { id: packet.id, revision: packet.revision };
      const references = [draft.id, ...Object.values(record(snapshot.references)).filter((v): v is string => typeof v === "string" && Boolean(v))];
      const conflict = await db.salesDocumentJacket.findFirst({ where: {
        organizationId: draft.organizationId, pathway: draft.pathway, id: { not: packet.id }, dealReference: { in: references }
      }, select: { id: true } });
      if (conflict) reason = "Multiple packets match this cash deal. Have a manager reconcile the packets before editing.";
    }
    if (packet && (packet.versions.length || packet.state !== "WORKING" || await db.documentLibraryPacket.findFirst({
      where: { id: packet.packetId, OR: [
        { auditEvents: { some: { action: "DEAL_FINANCIAL_RECORDED" } } },
        { documents: { some: { document: { source: { not: "GENERATED" }, OR: [
          { status: "ACCEPTED" }, { classificationSnapshot: { path: ["signed"], equals: true } }
        ] } } } }
      ] }, select: { id: true }
    }))) reason = "The packet has signed, reviewed, finalized or financial evidence. Use the source correction workflow.";
  }
  return { draft, fields, reason, workingPacket };
}

export async function readRetailCashTerms(actor: AuthenticatedUser, draftId: string) {
  const result = await prisma.$transaction(db => getTerms(actor, draftId, db), { isolationLevel: "RepeatableRead" });
  return result ? { draftId, revision: result.draft.revision, fields: result.fields, editable: !result.reason, reason: result.reason } : null;
}

export async function saveRetailCashTerms(actor: AuthenticatedUser, draftId: string, input: unknown) {
  const body = record(input), values = record(body.fields), entries = Object.entries(values);
  if (Object.keys(body).some(key => key !== "fields" && key !== "revision") || !Number.isSafeInteger(body.revision) || !entries.length ||
      entries.some(([key, value]) => !termKeys.includes(key as CashTermKey) || typeof value !== "string" || value.length > 16)) {
    throw new SalesDocumentsError("Choose valid cash worksheet fields and reopen the current revision.");
  }
  const changes: Partial<Fields> = {};
  for (const [key, value] of entries) {
    const raw = (value as string).trim();
    if (!raw && key === "sellingPrice") throw new SalesDocumentsError("Enter the selling price.");
    try { changes[key as CashTermKey] = raw ? (cashCents(raw) / 100).toFixed(2) : ""; }
    catch { throw new SalesDocumentsError("Enter a supported nonnegative amount with up to two decimal places."); }
  }
  return prisma.$transaction(async db => {
    const result = await getTerms(actor, draftId, db);
    if (!result) throw new SalesDocumentsError("This cash deal is unavailable.", 404);
    const { draft, fields, reason } = result;
    if (reason || draft.revision !== body.revision) throw new SalesDocumentsError(reason || "This deal changed. Reopen it before editing.", 409);
    const snapshot = record(draft.snapshot), form = record(snapshot["desk:form"]), facts = { ...record(snapshot[factsKey]) };
    const { sellingPrice, ...otherTerms } = changes;
    const updatedFacts = { ...facts, ...otherTerms }, price = sellingPrice ?? fields.sellingPrice;
    const cashFacts = cashSaleFacts(updatedFacts);
    try {
      const invalid = cashSaleAmountError(cashSaleTotals(price, cashFacts), cashFacts);
      if (invalid) throw new SalesDocumentsError(invalid);
    } catch (error) { throw new SalesDocumentsError(error instanceof Error ? error.message : "Review the cash worksheet amounts."); }
    const next = { ...snapshot, "desk:form": { ...form, amount: price }, [factsKey]: updatedFacts };
    const history = Array.isArray(draft.statusHistory) ? draft.statusHistory : [];
    const changed = await db.dealDeskDraft.updateMany({ where: { id: draftId, revision: draft.revision, status: "IN_PROGRESS", ownerUserId: draft.ownerUserId },
      data: { snapshot: next as Prisma.InputJsonValue, revision: { increment: 1 }, statusHistory: [
        ...history, { action: "RETAIL_CASH_TERMS_UPDATED", actorId: actor.id, actorName: actor.name, at: new Date().toISOString(),
          previousRevision: draft.revision, previous: Object.fromEntries(entries.map(([key]) => [key, fields[key as CashTermKey]])), changes }
      ] as Prisma.InputJsonValue } });
    if (changed.count !== 1) throw new SalesDocumentsError("This deal changed. Reopen it before editing.", 409);
    // A staff member may have opened the previous figures before this edit. The
    // packet service checks its own revision before accepting uploads and reviews.
    if (result.workingPacket) {
      const packetWrite = await db.salesDocumentJacket.updateMany({
        where: { id: result.workingPacket.id, revision: result.workingPacket.revision, state: "WORKING" },
        data: { revision: { increment: 1 } }
      });
      if (packetWrite.count !== 1) throw new SalesDocumentsError("The packet changed. Reopen the cash worksheet.", 409);
    }
    return { draftId, revision: draft.revision + 1, fields: { ...fields, ...changes }, editable: true, reason: null };
  }, { isolationLevel: "Serializable" }).catch(error => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") throw new SalesDocumentsError("This deal changed. Reopen it before editing.", 409);
    throw error;
  });
}
