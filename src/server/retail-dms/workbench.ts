import type { Prisma } from "@prisma/client";
import { cashMoney } from "@/lib/cash-retail-sale";
import { financialEntry, record } from "@/lib/deal-dashboard-enterprise";
import { retailReceiptCoverage } from "@/lib/retail-payment-receipts";
import { getRetailSharedCashDraftIds, readRetailCashTerms } from "./shared-cash-terms";
import { savedDealSummary } from "@/lib/deal-saved-summary";
import { isSalesDocumentPathway, SALES_DOCUMENT_PATHWAYS } from "@/lib/sales-document-pathways";
import { paperworkRows, savedPromises, tradeWorksheet, workbenchAction } from "@/features/retail-dms/workbench-model";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { prisma } from "@/server/db/client";
import { canOpenDocumentLibrary } from "@/server/document-library/permission-policy";
import { canUseOwnDeals } from "@/server/policies/access";
import { canManageDeals } from "@/server/sales-documents/dashboard-operations";
import { SalesDocumentsError } from "@/server/sales-documents/domain";
import { getSalesDocumentJacket } from "@/server/sales-documents/service";
import { resolveSoldPaperworkPacket } from "@/server/sales-documents/sold-paperwork-packet";
import { readRetailCashDelivery } from "./cash-delivery";
import { getRetailDmsAccess } from "./access";
import { retailVisibleDraftWhere } from "./workbench-scope";

const selection = {
  ownerUserId: true, id: true, revision: true, dealNumber: true, status: true, updatedAt: true, customerId: true,
  customerName: true, vehicleReference: true, pathway: true, organizationId: true,
  snapshot: true, statusHistory: true, continuity: { select: { customerId: true, vehicleId: true,
    inventoryUnit: { select: { id: true, vehicleId: true, inventoryNumber: true, closedAt: true } } } }
} satisfies Prisma.DealDeskDraftSelect;
type Draft = Prisma.DealDeskDraftGetPayload<{ select: typeof selection }>;

async function loadPacket(user: AuthenticatedUser, draft: Draft) {
  let error = "";
  if (canOpenDocumentLibrary(user)) {
    try {
      const match = await resolveSoldPaperworkPacket(prisma, draft.organizationId, draft);
      if (match) {
        const refs = Object.values(record(record(draft.snapshot).references)).filter((value): value is string => typeof value === "string" && Boolean(value));
        const other = await prisma.salesDocumentJacket.findFirst({
          where: { organizationId: draft.organizationId, pathway: draft.pathway, id: { not: match.id },
            dealReference: { in: [draft.id, ...refs] } }, select: { id: true }
        });
        if (other) return { packet: null, error: "Multiple packets reference this sale. Ask a manager to confirm the correct jacket." };
        const view = await getSalesDocumentJacket(user, match.id);
        if (view.revision !== match.revision) {
          return { packet: null, error: "The packet changed during review. Reopen this deal." };
        }
        return { packet: view, error };
      }
    } catch (cause) {
      if (!(cause instanceof SalesDocumentsError) || ![404, 409].includes(cause.status)) throw cause;
      error = cause.message;
    }
  }
  return { packet: null, error };
}

async function loadFollowups(user: AuthenticatedUser, draft: Draft) {
  if (!canOpenDocumentLibrary(user)) return [];
  return prisma.task.findMany({
    where: {
      ...(canManageDeals(user) ? {} : { assignedUserId: user.id }),
      AND: [
        { templateSnapshot: { path: ["dealDashboard", "version"], equals: 1 } },
        { templateSnapshot: { path: ["dealDashboard", "organizationId"], equals: draft.organizationId } },
        { templateSnapshot: { path: ["dealDashboard", "draftId"], equals: draft.id } }
      ]
    },
    select: { id: true, title: true, status: true, dueAt: true, assignedUser: { select: { name: true } } },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }]
  });
}

async function packetEvidence(draft: Draft, packetId: string, jacketId: string) {
  const events = await prisma.documentLibraryAuditEvent.findMany({
    where: { organizationId: draft.organizationId, packetId, subjectType: "DEAL",
      action: { in: ["DEAL_FINANCIAL_RECORDED", "DEAL_MILESTONE_RECORDED"] } },
    select: { id: true, metadata: true, action: true, occurredAt: true, subjectId: true },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }]
  });
  const matchesSale = (subjectId: string) => subjectId === draft.id || subjectId === jacketId;
  const financialConflict = events.some(event => event.action === "DEAL_FINANCIAL_RECORDED" && !matchesSale(event.subjectId));
  const entries = events.filter(event => matchesSale(event.subjectId)).flatMap(event => {
    const entry = event.action === "DEAL_FINANCIAL_RECORDED" && financialEntry(event.id, event.metadata, event.occurredAt.toISOString());
    return entry ? [entry] : [];
  });
  const title = events.findLast(event => matchesSale(event.subjectId) && event.action === "DEAL_MILESTONE_RECORDED" && record(event.metadata).dimension === "TITLE");
  const titleState = record(title?.metadata).state;
  const coverage = retailReceiptCoverage(entries);
  const payment = coverage.receipts
    ? cashMoney(coverage.net) + " in net categorized receipts. " +
      (coverage.agreed === null ? "Agreed obligation unavailable." : (coverage.covered ? "Covers " : "Partial coverage of ") + cashMoney(coverage.agreed) + ".")
    : coverage.otherPayments ? "Payment recorded. Receipt method needs review." : "No categorized receipt on this packet";
  return { payment: financialConflict ? "Conflicting deal references. Manager reconciliation required." : payment,
    title: title && ["VERIFIED", "PENDING", "NOT_REQUIRED"].includes(String(titleState))
      ? String(titleState).replaceAll("_", " ") + " in Deal Operations" : "No title milestone on this packet" };
}

async function workbenchCashTerms(user: AuthenticatedUser, id: string) {
  try {
    return await readRetailCashTerms(user, id);
  } catch (error) {
    // The packet resolver reports conflicts separately in the workbench.
    if (error instanceof SalesDocumentsError && [403, 404, 409].includes(error.status)) return null;
    throw error;
  }
}

export async function readRetailWorkbench(user: AuthenticatedUser, id: string) {
  const scope = await getRetailDmsAccess(user);
  if (!scope || !canUseOwnDeals(user) || !resolveCrmNextAccess(user, { ownDeals: true }).allowed) return null;
  const sharedIds = await getRetailSharedCashDraftIds(user, undefined, id);
  const draft = await prisma.dealDeskDraft.findFirst({ where: { ...retailVisibleDraftWhere(scope, sharedIds), id }, select: selection });
  if (!draft?.continuity?.inventoryUnit || draft.customerId !== draft.continuity.customerId ||
    draft.continuity.vehicleId !== draft.continuity.inventoryUnit.vehicleId) return null;
  const snapshot = record(draft.snapshot);
  const own = draft.ownerUserId === user.id;
  const operationsAllowed = canOpenDocumentLibrary(user) && (own || canManageDeals(user));
  const [{ packet, error }, followups, delivery, cashTerms, owner] = await Promise.all([
    loadPacket(user, draft), operationsAllowed ? loadFollowups(user, draft) : [], readRetailCashDelivery(user, id),
    draft.pathway === "retail-sale" ? workbenchCashTerms(user, id) : null,
    own ? { name: user.name } : prisma.user.findUnique({ where: { id: draft.ownerUserId }, select: { name: true } })
  ]);
  const evidence = packet && operationsAllowed ? await packetEvidence(draft, packet.packetId, packet.id) : null;
  const summary = savedDealSummary({ ...draft, snapshot, status: undefined, updatedAt: draft.updatedAt.toISOString() });
  const rows = packet ? paperworkRows(packet) : [];
  const trade = tradeWorksheet(snapshot, draft.pathway);
  const sourceAction = workbenchAction({ id, status: draft.status, history: draft.statusHistory, termsError: summary.error,
    tradeBlocker: trade?.blockers[0], packetError: error, canReadPaperwork: canOpenDocumentLibrary(user), rows });
  const sourceEditor = sourceAction.href?.startsWith("/crm-next/deals/start");
  const soldDraftLink = sourceAction.href?.startsWith("/sales-documents?draftId");
  const action = !own && sourceEditor
    ? { label: cashTerms?.editable ? "Edit cash terms" : "Review cash terms", detail: cashTerms?.reason || "Review the saved worksheet on this deal.", href: "#cash-terms" }
    : !operationsAllowed && soldDraftLink
      ? { label: packet ? "Review saved packet" : "Paperwork handoff", detail: "The deal owner or an authorized manager can review sold paperwork.",
        href: packet ? "/sales-documents?jacketId=" + encodeURIComponent(packet.id) : null }
      : sourceAction;
  const history = (Array.isArray(draft.statusHistory) ? draft.statusHistory : []).map(record).reverse()
    .map(row => ({ status: typeof row.to === "string" ? row.to : "", action: typeof row.action === "string" ? row.action : "",
      at: typeof row.at === "string" ? row.at : "" }));
  const finalIds = own ? [] : await getRetailSharedCashDraftIds(user, undefined, id);
  const stillVisible = await prisma.dealDeskDraft.findFirst({ where: { ...retailVisibleDraftWhere(scope, finalIds), id, revision: draft.revision }, select: { id: true } });
  if (!stillVisible) return null;
  return { id, inventoryVehicleId: draft.continuity.vehicleId, inventoryUnitId: draft.continuity.inventoryUnit.id, revision: draft.revision, pathwayId: draft.pathway, delivery, dealNumber: draft.dealNumber, status: draft.status, updatedAt: draft.updatedAt, owner: owner?.name ?? "Former staff member", own, operationsAllowed, cashTerms,
    pathway: isSalesDocumentPathway(draft.pathway) ? SALES_DOCUMENT_PATHWAYS[draft.pathway] : draft.pathway,
    buyer: draft.customerName, vehicle: draft.vehicleReference, stock: draft.continuity.inventoryUnit.inventoryNumber,
    terms: summary.structure, highlights: own ? summary.highlights : summary.highlights.filter(item => item.label !== "Payment entered on worksheet" && item.label !== "Worksheet balance"), termsError: summary.error, trade, promise: savedPromises(snapshot, draft.pathway),
    packetState: packet?.state, packetHref: packet ? "/sales-documents?jacketId=" + encodeURIComponent(packet.id) : null,
    versions: packet?.versions ?? [], rows, history, followups, evidence, action, packetError: error, canReadPaperwork: canOpenDocumentLibrary(user) };
}
