import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), linkedContext: vi.fn(),
  db: {
    $queryRaw: vi.fn(), vendor: { findFirst: vi.fn() },
    vendorWorkJob: { findMany: vi.fn(), findFirst: vi.fn() },
    vendorRecordLink: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    vendorBillingDocument: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    vendorBillingSettlement: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    vendorBillingAllocation: { create: vi.fn() }, vendorBillingWorkReview: { findUnique: vi.fn() },
    vendorBillingEvent: { findUnique: vi.fn(), create: vi.fn() },
    vendorBillingLine: { deleteMany: vi.fn(), findMany: vi.fn() }, vendorBillingDueItem: { deleteMany: vi.fn(), create: vi.fn() },
  },
}));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/server/policies/access", () => ({ isManager: () => true }));
vi.mock("@/server/vendors/recon-invoice-handoff", () => ({
  linkedReconContext: mocks.linkedContext, reconTicketPrefix: "RECON-VENDOR-", checkReconAcceptance: vi.fn(),
  linkReconDraft: vi.fn(), prepareReconDraft: vi.fn(), validateReconDraftEdit: vi.fn(),
}));

import { commandVendorBilling } from "@/server/vendors/vendor-billing-service";
import { VendorBillingError } from "@/lib/vendor-billing";

const actor = { id: "manager", isActive: true } as AuthenticatedUser;
const contextual = { id: "job-recon", jobNumber: "RECON-VENDOR-visit", vehicleReference: "VIN-1", workType: "Outside repair", workDescription: "Bodywork", serviceDate: new Date("2025-01-01T00:00:00Z"), amount: null };
const ordinary = { id: "job-other", jobNumber: "WORK-1", vehicleReference: "VIN-2" };
const issued = new Date("2025-01-01T00:00:00Z");
const doc = { id: "bill-1", version: 1, status: "POSTED", direction: "PAYABLE", kind: "INVOICE", amountCents: 10000, issueDate: issued, sourceReference: "Original invoice", taxCents: 0, lines: [{ workJobId: contextual.id, amountCents: 10000 }], allocations: [], agreement: null };
const other = { ...doc, id: "bill-2", lines: [{ workJobId: ordinary.id }] };
const original = { id: "settlement-1", kind: "PAYMENT", amountCents: 1000, date: issued, allocations: [{ documentId: other.id, amountCents: 500, effectiveDate: issued }, { documentId: doc.id, amountCents: 500, effectiveDate: issued }] };
const common = { commandKey: "stable-command-key", reference: "Evidence 1", reason: "Documented correction", date: "2025-01-02" };
const noWrites = () => {
  for (const fn of [mocks.db.vendorBillingDocument.create, mocks.db.vendorBillingDocument.update, mocks.db.vendorBillingSettlement.create, mocks.db.vendorBillingSettlement.update, mocks.db.vendorBillingAllocation.create, mocks.db.vendorBillingEvent.create, mocks.db.vendorBillingLine.deleteMany]) expect(fn).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.db.vendor.findFirst.mockResolvedValue({ id: "vendor", status: "ACTIVE" });
  mocks.db.vendorWorkJob.findMany.mockResolvedValue([contextual]);
  mocks.db.vendorWorkJob.findFirst.mockImplementation(async ({ where }) => where.id === contextual.id ? contextual : ordinary);
  mocks.db.vendorBillingDocument.findFirst.mockImplementation(async ({ where }) => where.id === doc.id ? doc : other);
  mocks.db.vendorRecordLink.findMany.mockImplementation(async ({ where }) => where.recordId === doc.id ? [{ relationshipType: "RECON_WORK_INVOICE:visit" }] : []);
  mocks.db.vendorBillingSettlement.findFirst.mockImplementation(async ({ where }) => where.id ? original : null);
  // Simulate a manager allowed to view the vendor's contextual work, but denied
  // SERVICE_BILLING_MANAGE at its store. General vendor read preflight passes.
  mocks.linkedContext.mockImplementation(async (_db, _vendor, job, _actor, manage) => {
    if (job.id === contextual.id && manage) throw new VendorBillingError("This Recon vendor bill is outside your financial scope.", 403);
    return job.id === contextual.id ? { order: { id: "ro" } } : null;
  });
  // Stop after observing transaction writes; these are pure mocks, no database.
  mocks.transaction.mockImplementation(async callback => { await callback(mocks.db); throw new Error("TRANSACTION_OBSERVED"); });
});

const draftFields = { direction: "PAYABLE", number: "B-100", title: "Body repair", issueDate: "2025-01-01", dueDate: "2025-01-02", sourceReference: "Original invoice", tax: "0" };
const repairLine = { description: "Body repair", amount: "100.00", workJobId: contextual.id };
const accepted = () => mocks.linkedContext.mockResolvedValue({ order: { id: "ro" } });

describe("exact Recon invoice links", () => {
  it("does not let generic create or ordinary edit attach a contextual ticket", async () => {
    accepted();
    await expect(commandVendorBilling(actor, "vendor", { ...common, ...draftFields, action: "CREATE_DOCUMENT", lines: [repairLine] })).rejects.toMatchObject({ status: 403 });
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...other, status: "DRAFT" });
    await expect(commandVendorBilling(actor, "vendor", { ...common, ...draftFields, action: "EDIT_DOCUMENT", documentId: other.id, version: 1, lines: [repairLine] })).rejects.toMatchObject({ status: 403 });
    noWrites();
  });

  it.each([{ workJobId: ordinary.id }, { workJobId: "" }])("does not let a linked draft acquire non-contextual work: %o", async extra => {
    accepted();
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, status: "DRAFT" });
    await expect(commandVendorBilling(actor, "vendor", { ...common, ...draftFields, action: "EDIT_DOCUMENT", documentId: doc.id, version: 1, lines: [repairLine, { ...repairLine, ...extra }] })).rejects.toMatchObject({ status: 409 });
    noWrites();
  });

  it.each([[], [{ relationshipType: "RECON_WORK_INVOICE:wrong" }], [{ relationshipType: "RECON_WORK_INVOICE:visit" }, { relationshipType: "RECON_WORK_INVOICE:wrong" }]])("fails closed on missing, wrong or duplicate link: %o", async (...links) => {
    accepted();
    mocks.db.vendorRecordLink.findMany.mockResolvedValue(links);
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, status: "DRAFT" });
    await expect(commandVendorBilling(actor, "vendor", { ...common, action: "POST_DOCUMENT", documentId: doc.id, version: 1 })).rejects.toThrow(/Reconcile the existing record/);
    noWrites();
  });

  it.each([[{ workJobId: contextual.id }, { workJobId: ordinary.id }], [{ workJobId: contextual.id }, { workJobId: null }], [{ workJobId: ordinary.id }]])("blocks payment on historical ambiguous or orphaned links", async (...lines) => {
    accepted();
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, lines });
    await expect(commandVendorBilling(actor, "vendor", { ...common, action: "PAYMENT", amount: "1.00", confirmed: true, allocations: [{ documentId: doc.id, amount: "1.00" }] })).rejects.toThrow(/Reconcile the existing record/);
    noWrites();
  });

  it("permits authorized corrections with all lines attached to the exact original visit", async () => {
    accepted();
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, status: "DRAFT" });
    mocks.db.vendorBillingDocument.update.mockResolvedValue({ ...doc, status: "DRAFT" });
    await expect(commandVendorBilling(actor, "vendor", { ...common, ...draftFields, action: "EDIT_DOCUMENT", documentId: doc.id, version: 1, lines: [repairLine] })).rejects.toThrow("TRANSACTION_OBSERVED");
    expect(mocks.db.vendorBillingDocument.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ lines: { create: [expect.objectContaining({ workJobId: contextual.id })] } }) }));
  });

  it("requires original invoice evidence before any contextual posting or payment", async () => {
    accepted();
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, status: "DRAFT", sourceReference: "  ", taxCents: 400, amountCents: 10400 });
    await expect(commandVendorBilling(actor, "vendor", { ...common, action: "POST_DOCUMENT", documentId: doc.id, version: 1 })).rejects.toThrow(/original invoice or document reference/);
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, sourceReference: "", taxCents: 400, amountCents: 10400 });
    await expect(commandVendorBilling(actor, "vendor", { ...common, action: "PAYMENT", amount: "1.00", confirmed: true, allocations: [{ documentId: doc.id, amount: "1.00" }] })).rejects.toThrow(/original invoice or document reference/);
    noWrites();
  });

  it("posts documented separately stated tax beyond approved work subtotal, but not excess work", async () => {
    mocks.linkedContext.mockResolvedValue({ order: { id: "ro", vehicleId: "vehicle" }, work: {} });
    mocks.db.vendorBillingWorkReview.findUnique.mockResolvedValue({ accepted: true, identityBasis: "REGISTRY", repairOrderId: "ro", vehicleId: "vehicle", approvedAmountCents: 10000, scopeSnapshot: { vehicleReference: contextual.vehicleReference, workType: contextual.workType, workDescription: contextual.workDescription, serviceDate: "2025-01-01", amount: null } });
    mocks.db.vendorBillingLine.findMany.mockResolvedValue([]);
    const taxable = { ...doc, status: "DRAFT", taxCents: 400, amountCents: 10400 };
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue(taxable);
    mocks.db.vendorBillingDocument.update.mockResolvedValue({ ...taxable, status: "POSTED", approvedById: actor.id });
    const post = { ...common, action: "POST_DOCUMENT", documentId: doc.id, version: 1 };
    await expect(commandVendorBilling(actor, "vendor", post)).rejects.toThrow("TRANSACTION_OBSERVED");
    expect(mocks.db.vendorBillingEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "POST_DOCUMENT", actorId: actor.id, detail: expect.objectContaining({ sourceReference: "Original invoice", taxCents: 400, amountCents: 10400, approvedById: actor.id }) }) });
    mocks.db.vendorBillingDocument.update.mockClear();
    mocks.db.vendorBillingEvent.create.mockClear();
    mocks.db.vendorBillingLine.findMany.mockResolvedValue([{ amountCents: 1 }]);
    await expect(commandVendorBilling(actor, "vendor", post)).rejects.toThrow(/exceeds the approved work amount/);
    noWrites();
  });
});

describe("contextual vendor financial mutation scope", () => {
  it.each(["CREDIT", "PAYMENT", "OFFSET"])("denies %s allocation at an unreadable management scope before writing", async action => {
    await expect(commandVendorBilling(actor, "vendor", { ...common, action, amount: "1.00", confirmed: true, agreed: true, allocations: [{ documentId: doc.id, amount: "1.00" }] })).rejects.toMatchObject({ status: 403 });
    expect(mocks.linkedContext).toHaveBeenCalledWith(mocks.db, "vendor", contextual, actor, false);
    expect(mocks.linkedContext).toHaveBeenCalledWith(mocks.db, "vendor", contextual, actor, true);
    noWrites();
  });

  it.each(["REVERSE_SETTLEMENT", "RECONCILE"])("denies %s when any existing allocation belongs to a forbidden store", async action => {
    await expect(commandVendorBilling(actor, "vendor", { ...common, action, settlementId: original.id })).rejects.toMatchObject({ status: 403 });
    noWrites();
  });

  it("cannot apply cash on an already-contextual settlement even if destination is ordinary", async () => {
    await expect(commandVendorBilling(actor, "vendor", { ...common, action: "APPLY_CASH", settlementId: original.id, documentId: other.id, amount: "1.00" })).rejects.toMatchObject({ status: 403 });
    noWrites();
  });

  it("cannot remove a contextual ticket from an existing draft via a generic edit", async () => {
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, status: "DRAFT" });
    await expect(commandVendorBilling(actor, "vendor", { ...common, action: "EDIT_DOCUMENT", documentId: doc.id, version: 1, direction: "PAYABLE", lines: [] })).rejects.toMatchObject({ status: 403 });
    noWrites();
  });

  it.each([["POST_DOCUMENT", "DRAFT"], ["VOID_DRAFT", "DRAFT"], ["DISPUTE_DOCUMENT", "POSTED"], ["RESOLVE_DISPUTE", "DISPUTED"]])("denies %s before changing document state", async (action, status) => {
    mocks.db.vendorBillingDocument.findFirst.mockResolvedValue({ ...doc, status });
    await expect(commandVendorBilling(actor, "vendor", { ...common, action, documentId: doc.id, version: 1 })).rejects.toMatchObject({ status: 403 });
    noWrites();
  });

  it("still allows an authorized store manager to record credit without forcing another QC review", async () => {
    mocks.linkedContext.mockResolvedValue({ order: { id: "ro" } });
    mocks.db.vendorBillingSettlement.create.mockResolvedValue({ id: "credit" });
    await expect(commandVendorBilling(actor, "vendor", { ...common, action: "CREDIT", amount: "1.00", allocations: [{ documentId: doc.id, amount: "1.00" }] })).rejects.toThrow("TRANSACTION_OBSERVED");
    expect(mocks.db.vendorBillingSettlement.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: "CREDIT", amountCents: 100 }) });
    expect(mocks.db.vendorBillingWorkReview.findUnique).not.toHaveBeenCalled();
    expect(mocks.db.vendorBillingEvent.create).toHaveBeenCalledTimes(1);
  });
});
