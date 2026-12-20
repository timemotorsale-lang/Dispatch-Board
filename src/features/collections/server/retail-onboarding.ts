/** Retail onboarding is an identity handoff only. DealerCenter remains the financial source. */
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { evaluateRetailMatch, type RetailIdentity } from "../domain/retail-onboarding";
import { toYmd } from "../domain/money-dates";
import { collectionsAccess, recordAccountEvent } from "./access";

type Db = Prisma.TransactionClient;
const PATHWAYS = ["bhph", "lease-to-own"];
const LINK_TYPE = "RETAIL_HANDOFF_LINKED", PENDING_TYPE = "RETAIL_HANDOFF_PENDING";
const trim = (value: unknown, limit = 120) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const dealSelect = { id: true, dealNumber: true, customerId: true, customerName: true, vehicleReference: true, pathway: true, revision: true, status: true, organizationId: true,
  continuity: { select: { organizationId: true, customerId: true, vehicleId: true,
    customer: { select: { id: true, organizationId: true, displayName: true, mergedIntoCustomerId: true, status: true } },
    vehicle: { select: { id: true, organizationId: true, vin: true, stockNumber: true, mergedIntoVehicleId: true, status: true } }
  } }
} as const satisfies Prisma.DealDeskDraftSelect;
const accountSelect = { id: true, version: true, externalAccountId: true, dealNumber: true, contractDate: true, buyerNameRaw: true, vehicleDescriptionRaw: true, stockNumberRaw: true, vin: true,
  customerId: true, vehicleId: true, accountType: true, lastImportRunId: true, missingFromImportAt: true, closedStatus: true, archivedAt: true } as const satisfies Prisma.CollectionAccountSelect;
type Deal = Prisma.DealDeskDraftGetPayload<{ select: typeof dealSelect }>;
type Account = Prisma.CollectionAccountGetPayload<{ select: typeof accountSelect }>;

function identity(deal: Deal): RetailIdentity | null {
  const c = deal.continuity, customer = c?.customer, car = c?.vehicle;
  if (!c || !customer || !car || !deal.customerId || customer.id !== deal.customerId || c.customerId !== customer.id || c.vehicleId !== car.id
    || [c.organizationId, customer.organizationId, car.organizationId].some(id => id !== deal.organizationId)
    || customer.mergedIntoCustomerId || car.mergedIntoVehicleId || ["MERGED", "RETIRED"].includes(customer.status) || car.status === "RETIRED") return null;
  return { customerId: customer.id, customerName: customer.displayName, vehicleId: car.id, vin: car.vin, stockNumber: car.stockNumber };
}
const sourceFingerprint = (source: RetailIdentity) => createHash("sha256").update(JSON.stringify(source)).digest("hex");
const dealWhere = (organizationId: string) => ({ organizationId, status: "SOLD", pathway: { in: PATHWAYS } });
function eventsForDeal(organizationId: string, draftId: string, type: string) {
  return { organizationId, type, after: { path: ["draftId"], equals: draftId } };
}
async function latestImport(db: Db, org: string) {
  return db.collectionsImportRun.findFirst({ where: { organizationId: org, profileKey: "DEALERCENTER_ACTIVE_ACCOUNTS", status: "COMMITTED" }, orderBy: [{ asOfDate: "desc" }, { committedAt: "desc" }, { id: "desc" }], select: { id: true, asOfDate: true } });
}
async function importedCandidates(db: Db, org: string, id: RetailIdentity, reference: string) {
  const OR: Prisma.CollectionAccountWhereInput[] = [{ vehicleId: id.vehicleId }];
  if (id.vin) OR.push({ vin: { equals: id.vin, mode: "insensitive" } });
  if (id.stockNumber) OR.push({ stockNumberRaw: { equals: id.stockNumber, mode: "insensitive" } });
  const scope = { organizationId: org, archivedAt: null, closedStatus: null };
  const [exact, byVehicle] = await Promise.all([
    reference ? db.collectionAccount.findFirst({ where: { ...scope, externalAccountId: reference }, select: accountSelect }) : null,
    db.collectionAccount.findMany({ where: { ...scope, OR }, select: accountSelect, orderBy: [{ contractDate: "desc" }, { id: "asc" }], take: 101 })
  ]);
  return exact ? [exact, ...byVehicle.filter(account => account.id !== exact.id)].slice(0, 101) : byVehicle;
}
function candidate(account: Account, id: RetailIdentity, latestId: string | undefined, existingDealLink: boolean) {
  const assessment = evaluateRetailMatch(id, account);
  const blocked = existingDealLink ? "Another retail handoff already links this account."
    : account.lastImportRunId !== latestId ? "This account is not present in the latest committed report."
    : assessment.blocked;
  return { id: account.id, version: account.version, reference: account.externalAccountId, dealNumber: account.dealNumber,
    contractDate: toYmd(account.contractDate), buyer: account.buyerNameRaw, vehicle: account.vehicleDescriptionRaw, stock: account.stockNumberRaw, vin: account.vin,
    accountType: account.accountType, evidence: assessment.evidence, eligible: !blocked, blocked };
}

export async function getRetailOnboarding(actor: AuthenticatedUser | null, options: { query?: string; draftId?: string; reference?: string; page?: number } = {}) {
  const { organizationId: org } = await collectionsAccess(actor, "IMPORT");
  const query = trim(options.query), draftId = trim(options.draftId), reference = trim(options.reference);
  const page = Math.max(1, Math.min(100000, Math.floor(options.page || 1))), pageSize = 30;
  const where: Prisma.DealDeskDraftWhereInput = { ...dealWhere(org), ...(query ? { OR: [{ customerName: { contains: query, mode: "insensitive" } }, { vehicleReference: { contains: query, mode: "insensitive" } }, ...(/^\d{1,9}$/.test(query) ? [{ dealNumber: Number(query) }] : [])] } : {}) };
  const [deals, total, selected, latest] = await Promise.all([
    prisma.dealDeskDraft.findMany({ where, select: dealSelect, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: pageSize, skip: (page - 1) * pageSize }),
    prisma.dealDeskDraft.count({ where }),
    draftId ? prisma.dealDeskDraft.findFirst({ where: { ...dealWhere(org), id: draftId }, select: dealSelect }) : null,
    latestImport(prisma, org)
  ]);
  // One persisted event per handoff, keyed by draft ID; no extra provisional CollectionAccount.
  const ids = deals.map(d => d.id);
  const pageEvents = ids.length ? await prisma.collectionAccountEvent.findMany({ where: { organizationId: org, type: { in: [LINK_TYPE, PENDING_TYPE] }, OR: ids.map(id => ({ after: { path: ["draftId"], equals: id } })) }, select: { type: true, accountId: true, after: true } }) : [];
  function statusFor(d: Deal) {
    const events = pageEvents.filter(e => e.after && typeof e.after === "object" && !Array.isArray(e.after) && e.after.draftId === d.id);
    return events.some(e => e.type === LINK_TYPE) ? "Linked" : events.some(e => e.type === PENDING_TYPE) ? "Awaiting import" : identity(d) ? "Review" : "Missing deal identity";
  }
  const source = selected ? identity(selected) : null;
  const [linkedEvent, pendingEvent, matches] = selected ? await Promise.all([
    prisma.collectionAccountEvent.findFirst({ where: eventsForDeal(org, selected.id, LINK_TYPE), select: { accountId: true, reason: true, after: true } }),
    prisma.collectionAccountEvent.findFirst({ where: eventsForDeal(org, selected.id, PENDING_TYPE), select: { reason: true } }),
    source ? importedCandidates(prisma, org, source, reference) : []
  ]) : [null, null, []] as const;
  const conflictingLinks = matches.length ? await prisma.collectionAccountEvent.findMany({ where: { organizationId: org, type: LINK_TYPE, accountId: { in: matches.map(a => a.id) } }, select: { accountId: true } }) : [];
  const linkedAccount = linkedEvent?.accountId ? await prisma.collectionAccount.findFirst({ where: { organizationId: org, id: linkedEvent.accountId }, select: accountSelect }) : null;
  const linkedMatches = Boolean(linkedAccount && source && linkedAccount.customerId === source.customerId && linkedAccount.vehicleId === source.vehicleId);
  return { query, page, total, pageSize, reference, asOf: toYmd(latest?.asOfDate), selectedUnavailable: Boolean(draftId && !selected),
    deals: deals.map(d => ({ id: d.id, number: d.dealNumber, buyer: d.customerName, vehicle: d.vehicleReference, pathway: d.pathway, status: statusFor(d) })),
    selected: selected ? { id: selected.id, revision: selected.revision, number: selected.dealNumber, pathway: selected.pathway, buyer: selected.customerName, vehicle: selected.vehicleReference, source, sourceFingerprint: source ? sourceFingerprint(source) : "",
      linked: linkedEvent ? { accountId: linkedEvent.accountId, reason: linkedEvent.reason, matches: linkedMatches } : null, pending: pendingEvent?.reason ?? null,
      candidates: source ? matches.slice(0, 100).map(a => candidate(a, source, latest?.id, conflictingLinks.some(e => e.accountId === a.id))) : [], moreCandidates: matches.length > 100 } : null };
}

export async function saveRetailOnboarding(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  const access = await collectionsAccess(actor, "IMPORT"), org = access.organizationId;
  const draftId = trim(input.draftId), accountId = trim(input.accountId), reason = trim(input.reason, 1000);
  if (!draftId || !Number.isInteger(input.draftRevision) || reason.length < 5 || input.confirmed !== true || !["LINK", "PENDING"].includes(String(input.action))) throw new CollectionsError("Confirm the reviewed deal and enter an evidence note of at least five characters.");
  if (input.action === "LINK" && (!accountId || !Number.isInteger(input.accountVersion))) throw new CollectionsError("Refresh the account selection before confirming.", 409);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-automation:${org}`}))`;
    // The retail workflow updates the draft row and revision in its own transactions.
    await tx.$queryRaw`SELECT id FROM "DealDeskDraft" WHERE id = ${draftId} AND "organizationId" = ${org} FOR UPDATE`;
    // Customer/vehicle and continuity edits need not increment the draft revision.
    await tx.$queryRaw`SELECT c.id FROM "DealWorkflowContext" c JOIN "Customer" u ON u.id = c."customerId" JOIN "Vehicle" v ON v.id = c."vehicleId" WHERE c."draftId" = ${draftId} AND c."organizationId" = ${org} AND u."organizationId" = ${org} AND v."organizationId" = ${org} FOR SHARE OF c, u, v`;
    const deal = await tx.dealDeskDraft.findFirst({ where: { ...dealWhere(org), id: draftId }, select: dealSelect });
    if (!deal || deal.revision !== input.draftRevision) throw new CollectionsError("The sold deal changed or is unavailable. Refresh the handoff before continuing.", 409);
    const source = identity(deal);
    if (!source) throw new CollectionsError("The Retail deal needs a verified, same-company customer and vehicle before handoff.", 409);
    if (sourceFingerprint(source) !== input.sourceFingerprint) throw new CollectionsError("The retail customer or vehicle identity changed. Refresh the handoff before continuing.", 409);
    const linked = await tx.collectionAccountEvent.findFirst({ where: eventsForDeal(org, deal.id, LINK_TYPE), select: { accountId: true } });
    if (linked) {
      if (input.action === "LINK" && linked.accountId === accountId && await tx.collectionAccount.findFirst({ where: { organizationId: org, id: accountId, customerId: source.customerId, vehicleId: source.vehicleId }, select: { id: true } })) return { ok: true, message: "This deal is already linked to the account." };
      throw new CollectionsError("A retail handoff already exists for this deal. Review the linked account before making any correction.", 409);
    }
    const provenance = { draftId: deal.id, draftRevision: deal.revision, dealNumber: deal.dealNumber, pathway: deal.pathway, customerId: source.customerId, vehicleId: source.vehicleId };
    if (input.action === "PENDING") {
      const previous = await tx.collectionAccountEvent.findFirst({ where: eventsForDeal(org, deal.id, PENDING_TYPE), select: { id: true } });
      if (!previous) await recordAccountEvent(tx, { organizationId: org, type: PENDING_TYPE, userId: access.actor.id, reason, after: provenance });
      return { ok: true, message: "Handoff recorded. Import the DealerCenter account before linking it; no balance or account was created." };
    }
    const [account, latest, accountAlreadyLinked] = await Promise.all([
      tx.collectionAccount.findFirst({ where: { id: accountId, organizationId: org }, select: accountSelect }), latestImport(tx, org),
      tx.collectionAccountEvent.findFirst({ where: { organizationId: org, type: LINK_TYPE, accountId }, select: { id: true } })
    ]);
    if (!account || !latest) throw new CollectionsError("Select an account from this company's committed DealerCenter report.", 404);
    if (account.version !== input.accountVersion) throw new CollectionsError("The DealerCenter account changed. Refresh and review it again.", 409);
    const check = candidate(account, source, latest.id, Boolean(accountAlreadyLinked));
    if (!check.eligible) throw new CollectionsError(check.blocked!, 409);
    const changed = await tx.collectionAccount.updateMany({ where: { id: account.id, organizationId: org, version: account.version, customerId: account.customerId, vehicleId: account.vehicleId, archivedAt: null, closedStatus: null, missingFromImportAt: null, lastImportRunId: latest.id }, data: { customerId: source.customerId, vehicleId: source.vehicleId, suggestedCustomerId: null, version: { increment: 1 } } });
    if (changed.count !== 1) throw new CollectionsError("The account changed before confirmation. Refresh the handoff and retry.", 409);
    await recordAccountEvent(tx, { organizationId: org, accountId, type: LINK_TYPE, userId: access.actor.id, reason,
      before: { customerId: account.customerId, vehicleId: account.vehicleId }, after: { ...provenance, importRunId: latest.id, evidence: check.evidence } });
    return { ok: true, message: "Retail deal linked to the existing DealerCenter account. Balances, payment terms, account type and servicing history were not changed." };
  });
}
