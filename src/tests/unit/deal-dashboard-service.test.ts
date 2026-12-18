import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
const mocks = vi.hoisted(() => ({ query: vi.fn(), jackets: vi.fn(), draftLedgers: vi.fn(), tasks: vi.fn(), bookings: vi.fn(), access: vi.fn(), taxes: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: {
  $queryRaw: mocks.query,
  salesDocumentJacket: { findMany: mocks.jackets },
  documentLibraryAuditEvent: { findMany: mocks.draftLedgers },
  task: { findMany: mocks.tasks },
  vehicleUseBooking: { findMany: mocks.bookings },
  complianceTaxRecord: { findMany: mocks.taxes },
} }));
vi.mock("@/server/compliance/service", () => ({ complianceAccess: mocks.access }));
import { buildDealDashboard } from "@/server/sales-documents/dashboard";
import { resolveDocumentStorageRuntimeFromEnv } from "@/server/document-library/storage-config";
import { salesDocumentRequirements } from "@/lib/sales-document-pathways";
const actor = { id: "staff-1", name: "Staff", isActive: true } as AuthenticatedUser;
const row = (id: string, status = "IN_PROGRESS") => ({ id, draftId: id, draftRevision: 1, jacketId: null, customerId: "customer-1", ownerId: actor.id, ownerName: actor.name, customerName: "Buyer", pathway: "retail-sale", status, packetState: null, createdAt: new Date("2026-10-01"), updatedAt: new Date("2026-11-01"), statusHistory: [] });
describe("scoped deal dashboard", () => {
  it("separates test-drive custody from finalized checkout paperwork", async () => {
    mocks.query.mockResolvedValue([{ ...row("drive"), pathway: "test-drive", jacketId: "drive-packet", packetState: "CHECKED_OUT" }]);
    mocks.jackets.mockResolvedValue([{ id: "drive-packet", requirements: [], versions: [{ phase: "CHECKOUT", disposition: "CHECKED_OUT" }], packet: { documents: [] } }]);
    const load = () => buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=drives"));
    const booking = { contextId: "drive", agreementJacketId: "drive-packet", status: "CHECKED_OUT", checkedOutAt: new Date(Date.now() - 60000), expectedReturnAt: new Date(Date.now() + 3600000), returnedAt: null };
    expect((await load()).items[0].operationalStatus).toEqual({ label: "Handoff unconfirmed", tone: "warning" });
    mocks.bookings.mockResolvedValue([booking]);
    expect((await load()).items[0]).toMatchObject({ operationalStatus: { label: "Test drive out", tone: "active" } });
    mocks.bookings.mockResolvedValue([{ ...booking, departureSnapshot: { commercialClaimsAtReconciliation: [{ dealNumber: 123, status: "SOLD" }, { dealNumber: 124, status: "SOLD" }] } }]);
    expect((await load()).items[0]).toMatchObject({ operationalStatus: { label: "Test drive out" }, needsAttention: true, indicators: { alerts: expect.arrayContaining(["Vehicle custody recorded; review 2 conflicting commercial deals"]) } });
    mocks.bookings.mockResolvedValue([{ ...booking, expectedReturnAt: new Date(Date.now() - 1000) }]);
    expect((await load()).items[0].operationalStatus?.label).toBe("Test drive overdue");
    mocks.bookings.mockResolvedValue([{ ...booking, status: "RETURNED_REVIEW", returnedAt: new Date() }]);
    expect((await load()).items[0].operationalStatus?.label).toBe("Returned · review");
    mocks.bookings.mockResolvedValue([{ ...booking, status: "RETURNED", returnedAt: new Date() }]);
    expect((await load()).items[0].operationalStatus?.label).toBe("Returned");
  });
  it("uses the accepted repair invoice version to show the same no-charge state as the packet", async () => {
    const requirements = salesDocumentRequirements("repairs");
    requirements.find(item => item.id === "payment-proof")!.noChargeRepair = { invoiceId: "invoice", invoiceVersionId: "invoice-v1", by: "manager", at: "2026-11-28" };
    for (const packetState of ["WORKING", "CLOSED"]) {
      mocks.query.mockResolvedValue([{ ...row("repair"), pathway: "repairs", jacketId: "repair-packet", packetState }]);
      mocks.jackets.mockResolvedValue([{ id: "repair-packet", requirements, versions: [], packet: { auditEvents: [], documents: [
        { document: { id: "invoice", documentType: "repair-invoice", status: "ACCEPTED", source: "MANUAL_UPLOAD", currentVersionId: "invoice-v1", createdAt: new Date() } },
        { document: { id: "authorization", documentType: "repair-authorization", status: "ACCEPTED", source: "MANUAL_UPLOAD", classificationSnapshot: { signed: true }, currentVersionId: "auth-v1", createdAt: new Date() } }
      ] } }]);
      const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=all"));
      expect(result.items[0].documentChecklist).toEqual(expect.arrayContaining([expect.objectContaining({ id: "payment-proof", status: "No charge confirmed" })]));
      if (packetState === "CLOSED") expect(result.items[0].stage).toBe("Completed");
    }
  });
  it("uses the same shortened checklist for saved lease counts and next actions", async () => {
    const removed = ["sales-agreement", "delivery-documents", "tax-fee-receipt", "buyers-guide", "binding-contract-disclosure"];
    const saved = [...removed.map(id => ({ id, label: id, phase: "CLOSING" as const, required: true, signed: true })), ...salesDocumentRequirements("lease-to-own")];
    mocks.query.mockResolvedValue([{ ...row("lease"), pathway: "lease-to-own", jacketId: "packet" }]);
    mocks.jackets.mockResolvedValue([{ id: "packet", requirements: saved, versions: [], packet: { documents: [], auditEvents: [] } }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=working"));
    expect(result.items[0].documentsTotal).toBe(7);
    expect(result.items[0].nextAction).toBe("DMV / title transfer paperwork");
    expect(result.items[0].documentChecklist?.some(item => removed.includes(item.id))).toBe(false);
    expect(saved).toHaveLength(12);
  });
  it("filters work areas before counts and pagination and preserves the original transaction identifiers", async () => {
    mocks.query.mockResolvedValue([row("working"), ...Array.from({ length: 26 }, (_, index) => ({ ...row(`sold-${index}`, "SOLD"), statusHistory: [{ to: "SOLD", at: "2026-10-01T18:00:00Z" }] })), { ...row("rental"), pathway: "daily-rental" }, row("lost", "LOST")]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=sold&status=ALL&page=2&pageSize=25&date=2026-11-08"));
    expect(result.total).toBe(26); expect(result.items).toHaveLength(1);
    expect(result.items[0].draftId).toBe(result.items[0].id);
    expect(result.dashboard.areaCounts).toMatchObject({ working: 1, sold: 26, rentals: 1, archive: 1 });
    expect(result.counts).toEqual({ SOLD: 26 });
    const working = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=working"));
    expect(working.items.map(item => item.id)).toEqual(["working"]);
    const history = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=archive&status=ALL"));
    expect(history.items.map(item => item.id)).toEqual(["lost"]);
    await expect(buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=__proto__"))).rejects.toMatchObject({ status: 400 });
  });
  it("shows active rentals and return alerts independently of generic working status", async () => {
    mocks.query.mockResolvedValue([{ ...row("rental"), pathway: "daily-rental" }]);
    mocks.bookings.mockResolvedValue([{ contextId: "rental", agreementJacketId: null, status: "CHECKED_OUT", startsAt: new Date(Date.now() - 120000), checkedOutAt: new Date(Date.now() - 60000), expectedReturnAt: new Date(Date.now() - 1000) }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams());
    expect(result.items[0]).toMatchObject({ stage: "Rental Overdue", needsAttention: true });
    expect(result.items[0].nextAction).toContain("actual return");
  });
  it("counts rental and loaner lifecycle stages before filtering rows and keeps closed paperwork separate from custody", async () => {
    const makeRental = (id: string, pathway = "daily-rental", status = "IN_PROGRESS") => ({ ...row(id, status), pathway });
    const custody = { startsAt: new Date("2026-11-01T15:00:00Z"), checkedOutAt: new Date("2026-11-01T15:00:00Z"), returnedAt: new Date("2026-11-02T15:00:00Z"), expectedReturnAt: new Date("2026-11-02T15:00:00Z"), departureSnapshot: null };
    mocks.query.mockResolvedValue([makeRental("draft"), makeRental("cancel", "vehicle-loaner", "CANCELLED"), { ...makeRental("held", "vehicle-loaner", "COMPLETED"), jacketId: "held-jacket", packetState: "CLOSED" }, makeRental("complete")]);
    mocks.jackets.mockResolvedValue([{ id: "held-jacket", requirements: [], versions: [{ phase: "RETURN", disposition: "CLOSED", finalizedAt: custody.returnedAt }], packet: { documents: [] } }]);
    mocks.bookings.mockResolvedValue([
      { ...custody, contextId: "held", agreementJacketId: "held-jacket", status: "RETURNED_REVIEW", returnSnapshot: null },
      { ...custody, contextId: "complete", status: "RETURNED", returnSnapshot: { completion: { recordedAt: "2026-11-03T03:30:00Z" } } },
    ]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=rentals&rentalStage=RETURNED_REVIEW"));
    expect(result.total).toBe(1);
    expect(result.dashboard.rentalCounts).toMatchObject({ DRAFT: 1, CANCELLED: 1, RETURNED_REVIEW: 1, COMPLETE: 1 });
    expect(result.items[0]).toMatchObject({ id: "held", rental: { occupancy: "Held · return review", actions: ["COMPLETE"] }, needsAttention: true });
    const closed = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("area=rentals&rentalStage=COMPLETE"));
    expect(closed.items[0]).toMatchObject({ id: "complete", completedDate: "2026-11-02" });
    await expect(buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("rentalStage=__proto__"))).rejects.toMatchObject({ status: 400 });
  });
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.query.mockResolvedValue([]);
    mocks.jackets.mockResolvedValue([]);
    mocks.draftLedgers.mockResolvedValue([]);
    mocks.tasks.mockResolvedValue([]);
    mocks.bookings.mockResolvedValue([]);
    mocks.access.mockRejectedValue({ status: 403 });
  });
  it("does not use the last edit as a completion date and keeps undated records out of period totals", async () => {
    mocks.query.mockResolvedValue([{ ...row("sold", "SOLD"), packetState: "CLOSED", statusHistory: [{ to: "SOLD", at: "2026-10-31T18:00:00Z" }] }, row("old", "COMPLETED"), { ...row("rental", "COMPLETED"), pathway: "daily-rental", statusHistory: [{ to: "COMPLETED", at: "2026-10-31T18:00:00Z" }] }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("date=2026-10-31&period=day&bucket=completed"));
    expect(result.total).toBe(1);
    expect(result.dashboard.summary.groups.find(group => group.key === "SALES")?.completed).toBe(1);
    expect(result.dashboard.summary.undatedCompleted).toBe(1);
    expect(result.dashboard.taxes.available).toBe(false);
    expect(mocks.taxes).not.toHaveBeenCalled();
  });
  it("keeps the first closed date when an addendum is finalized later", async () => {
    mocks.query.mockResolvedValue([{ ...row("closed"), jacketId: "packet-1", packetState: "CLOSED" }]);
    mocks.jackets.mockResolvedValue([{ id: "packet-1", requirements: [], packet: { documents: [] }, versions: [{ disposition: "CLOSED", finalizedAt: new Date("2026-11-15") }, { disposition: "CLOSED", finalizedAt: new Date("2026-10-15T18:00:00Z") }] }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("date=2026-10-31&period=month&bucket=completed"));
    expect(result.items[0].completedDate).toBe("2026-10-15");
  });
  it("does not double-count a shared packet but preserves archived drafts in the archive view", async () => {
    mocks.query.mockResolvedValue([{ ...row("active"), jacketId: "packet-1" }, { ...row("archived", "ARCHIVED"), jacketId: "packet-1" }]);
    const current = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("status=CURRENT"));
    expect(current.items.map(item => item.id)).toEqual(["active"]);
    expect(current.counts.ARCHIVED).toBe(1);
    const archived = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("status=ARCHIVED"));
    expect(archived.items.map(item => item.id)).toEqual(["archived"]);
  });
  it("applies group filters without broadening access to other employees' follow-ups", async () => {
    mocks.query.mockResolvedValue([row("sale"), { ...row("lease"), pathway: "lease-to-own" }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("group=LEASING"));
    expect(result.items.map(item => item.id)).toEqual(["lease"]);
    expect(mocks.tasks.mock.calls[0][0].where.assignedUserId).toBe(actor.id);
    await expect(buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("group=__proto__"))).rejects.toMatchObject({ status: 400 });
  });
  it("uses the packet's required-document blockers rather than blocking on optional forms", async () => {
    mocks.query.mockResolvedValue([{ ...row("ready"), jacketId: "packet-1" }]);
    mocks.jackets.mockResolvedValue([{ id: "packet-1", requirements: [{ id: "optional", phase: "CLOSING", required: false, signed: false, label: "Optional form" }], versions: [], packet: { documents: [] } }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("bucket=ready"));
    expect(result.items[0].stage).toBe("Ready to finalize");
    expect(result.dashboard.summary.ready).toBe(1);
  });
  it("counts a dated vehicle sale while keeping funding-pending work open", async () => {
    mocks.query.mockResolvedValue([{ ...row("unfunded", "SOLD"), packetState: "DELIVERED_FUNDING_PENDING", statusHistory: [{ to: "SOLD", at: "2026-10-31T18:00:00Z" }] }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("date=2026-10-31&period=day"));
    expect(result.items[0].stage).toBe("Awaiting funding");
    expect(result.dashboard.summary).toMatchObject({ sold: 1, funding: 1, completed: 0 });
  });
  it("keeps sold history while corrections or unwind reviews remain open work", async () => {
    mocks.query.mockResolvedValue([{ ...row("review", "PENDING"), packetState: "UNWIND_PENDING", statusHistory: [{ to: "SOLD", at: "2026-11-01T18:00:00Z", effectiveAt: "2026-10-15T18:00:00Z" }] }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("date=2026-10-31&period=month"));
    expect(result.items[0]).toMatchObject({ stage: "Unwind review pending", soldDate: "2026-10-15", needsAttention: true });
    expect(result.dashboard.summary).toMatchObject({ sold: 1, completed: 0 });
  });
  it("counts the sale immediately but keeps paperwork pending until its packet is finalized", async () => {
    mocks.query.mockResolvedValue([{ ...row("sold-pending", "SOLD"), statusHistory: [{ to: "SOLD", at: "2026-10-31T18:00:00Z" }] }]);
    const pending = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("date=2026-10-31&period=day&bucket=paperwork"));
    expect(pending.items[0]).toMatchObject({ stage: "Sold · paperwork pending", needsAttention: true, nextAction: "Complete sold deal" });
    expect(pending.dashboard.summary).toMatchObject({ sold: 1, completed: 0, paperwork: 1 });
    mocks.query.mockResolvedValue([{ ...row("sold-pending", "SOLD"), packetState: "CLOSED", statusHistory: [{ to: "SOLD", at: "2026-10-31T18:00:00Z" }] }]);
    const complete = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("date=2026-10-31&period=day"));
    expect(complete.dashboard.summary).toMatchObject({ sold: 1, completed: 1, paperwork: 0 });
  });
  it("keeps reminders on the exact deal when the same customer has two deals", async () => {
    mocks.query.mockResolvedValue([row("deal-a"), row("deal-b")]);
    mocks.tasks.mockResolvedValue([{ id: "task-a", assignedUserId: actor.id, title: "Only deal A follow-up", dueAt: new Date("2026-10-01"), templateSnapshot: { dealDashboard: { version: 1, organizationId: resolveDocumentStorageRuntimeFromEnv().organizationId, draftId: "deal-a", jacketId: null } } }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("bucket=overdue"));
    expect(result.items.map(item => item.id)).toEqual(["deal-a"]);
    expect(result.items[0].nextAction).toBe("Only deal A follow-up");
  });
  it("surfaces overdue vehicle returns and does not treat them as overdue reminders", async () => {
    mocks.query.mockResolvedValue([{ ...row("rental"), pathway: "daily-rental", jacketId: "rental-packet", packetState: "CHECKED_OUT" }]);
    mocks.bookings.mockResolvedValue([{ contextId: "rental", agreementJacketId: "rental-packet", status: "CHECKED_OUT", checkedOutAt: new Date("2025-12-31"), expectedReturnAt: new Date("2026-01-01") }]);
    const returns = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("bucket=returns"));
    expect(returns.items[0]).toMatchObject({ nextAction: "Contact the customer and record actual return or an approved extension", indicators: { overdue: false, alerts: expect.arrayContaining(["Vehicle return is overdue."]) } });
    expect((await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("bucket=overdue"))).total).toBe(0);
  });
  it("rejects team scope for staff and shows no-follow-up work explicitly", async () => {
    await expect(buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("workspace=TEAM"))).rejects.toMatchObject({ status: 403 });
    mocks.query.mockResolvedValue([row("unattended")]);
    expect((await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("bucket=unattended"))).items[0].indicators?.unattended).toBe(true);
  });
  it("keeps expired insurance actionable after the paperwork is completed", async () => {
    mocks.query.mockResolvedValue([{ ...row("completed-lease", "SOLD"), pathway: "lease-to-own", packetState: "CLOSED", insuranceExpirationDate: "2025-01-01" }]);
    const result = await buildDealDashboard(actor, Prisma.sql`SELECT 1`, new URLSearchParams("bucket=attention"));
    expect(result.items[0]).toMatchObject({ stage: "Completed", needsAttention: true, indicators: { alerts: expect.arrayContaining(["Recorded insurance expired 2025-01-01 · verify coverage"]) } });
  });
  it("preserves verified financial activity after a deal is archived", async () => {
    mocks.query.mockResolvedValue([{ ...row("archived-money", "ARCHIVED"), jacketId: "packet-money" }]);
    mocks.jackets.mockResolvedValue([{ id: "packet-money", requirements: [], versions: [], packet: { documents: [], auditEvents: [{ id: "payment", action: "DEAL_FINANCIAL_RECORDED", occurredAt: new Date("2026-10-31T18:00:00Z"), metadata: { kind: "PAYMENT", amountCents: 50000, businessDate: "2026-10-31", reference: "BANK-ARCHIVED" } }] } }]);
    const manager = { ...actor, roles: ["General Manager"], duties: { direct: [], roleDefaults: [], all: [] } };
    const result = await buildDealDashboard(manager, Prisma.sql`SELECT 1`, new URLSearchParams("status=CURRENT&date=2026-10-31&period=day"));
    expect(result.items).toHaveLength(0);
    expect(result.dashboard.financials).toMatchObject({ recordedDeals: 1, paymentsCents: 50000, netCents: 50000 });
  });
  it("includes a daily rental payment recorded before the deal has a document packet", async () => {
    mocks.query.mockResolvedValue([{ ...row("rental"), pathway: "daily-rental" }, row("sale")]);
    mocks.draftLedgers.mockResolvedValue([{ id: "rental-payment", subjectId: "rental", action: "DEAL_FINANCIAL_RECORDED",
      occurredAt: new Date("2026-10-31T18:00:00Z"), metadata: { kind: "PAYMENT", amountCents: 5000, businessDate: "2026-10-31", reference: "CASH-RENTAL" } }]);
    const manager = { ...actor, roles: ["General Manager"], duties: { direct: [], roleDefaults: [], all: [] } };
    const result = await buildDealDashboard(manager, Prisma.sql`SELECT 1`, new URLSearchParams("date=2026-10-31&period=day"));
    expect(mocks.draftLedgers).toHaveBeenCalledWith(expect.objectContaining({ where: {
      organizationId: resolveDocumentStorageRuntimeFromEnv().organizationId,
      subjectType: "DEAL", subjectId: { in: ["rental"] }, packetId: null, action: "DEAL_FINANCIAL_RECORDED",
    } }));
    expect(result.dashboard.financials).toMatchObject({ recordedDeals: 1, paymentsCents: 5000, netCents: 5000 });
  });
});
