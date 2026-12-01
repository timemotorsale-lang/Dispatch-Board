import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";

const mocks = vi.hoisted(() => ({ findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn(), preserved: vi.fn() }));
const identities = vi.hoisted(() => ({ customer: vi.fn(), vehicle: vi.fn(), context: vi.fn(), upsert: vi.fn(), lock: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { dealDeskDraft: mocks, $transaction: (run: (db: unknown) => unknown) => run({ dealDeskDraft: mocks, vehicleUseBooking: { count: mocks.count }, salesDocumentJacket: { findFirst: mocks.preserved }, $executeRaw: identities.lock, dealWorkflowContext: { findUnique: identities.context, upsert: identities.upsert } }) } }));
vi.mock("@/server/deal-continuity/identities", () => ({ dealOrganization: () => "test-org", dealDocumentOrganization: () => "test-org", dealVehicle: identities.vehicle, dealCustomer: identities.customer }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: () => ({ organizationId: "test-org" }) }));
import { archiveDuplicateDealDraft, listDealDrafts, listSavedDealLibrary, readDealDeskDraft, saveDealDeskDraft, sanitizeDealDraftSnapshot } from "@/server/sales-documents/deal-drafts";

const actor: AuthenticatedUser = { id: "staff-1", name: "Staff", email: "staff@local.test", isActive: true, roles: ["Sales"], duties: { direct: [], roleDefaults: [], all: [] } };
const draft = { id: "draft-12345678", revision: 0, pathway: "bhph", customerName: "Buyer", vehicleReference: "Vehicle", snapshot: { "bhph:terms": { salePrice: "$14000", downPayment: "$2000" } } };

describe("Saved deal draft controls", () => {
  it("only exposes the narrow cross-owner rental action record to a manager", async () => {
    mocks.findFirst.mockReset();
    const manager = { ...actor, roles: ["General Manager"] };
    const assignment = { id: draft.id, pathway: "daily-rental", revision: 4, customerName: "Renter", vehicleReference: "Vehicle" };
    mocks.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(assignment);
    await expect(readDealDeskDraft(manager, draft.id, true)).resolves.toEqual({ ...assignment, snapshot: {}, rentalActionOnly: true });
    expect(mocks.findFirst.mock.calls[1][0].select).not.toHaveProperty("snapshot");
    mocks.findFirst.mockReset().mockResolvedValue(null);
    await expect(readDealDeskDraft(actor, draft.id, true)).rejects.toMatchObject({ status: 404 });
    expect(mocks.findFirst).toHaveBeenCalledOnce();
  });
  it("lets the database assign the number and prevents a client from replacing it", async () => {
    mocks.findUnique.mockResolvedValue(null); mocks.create.mockImplementation(({ data }) => ({ ...data, dealNumber: 1234 }));
    expect((await saveDealDeskDraft(actor, { ...draft, dealNumber: 9999 })).dealNumber).toBe(1234);
    expect(mocks.create.mock.calls[0][0].data).not.toHaveProperty("dealNumber");
    mocks.findUnique.mockResolvedValue({ organizationId: "test-org", ownerUserId: actor.id, dealNumber: 1234 });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    await saveDealDeskDraft(actor, { ...draft, revision: 1, dealNumber: 9999 });
    expect(mocks.updateMany.mock.calls[0][0].data).not.toHaveProperty("dealNumber");
  });
  it("searches the saved-deal library by assigned number", async () => {
    mocks.findMany.mockResolvedValue([]);mocks.count.mockResolvedValue(0);mocks.groupBy.mockResolvedValue([]);
    await listSavedDealLibrary(actor, new URLSearchParams({ search: "1234" }));
    expect(mocks.findMany.mock.calls[0][0].where.OR).toContainEqual({ dealNumber: 1234 });
    expect(mocks.findMany.mock.calls[0][0].select.dealNumber).toBe(true);
  });
  beforeEach(() => vi.resetAllMocks());
  it("requires an active permitted staff account", async () => {
    await expect(saveDealDeskDraft(null, draft)).rejects.toMatchObject({ status: 401 });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("scopes retrieval and listings to the current staff member and organization", async () => {
    mocks.findFirst.mockResolvedValue(null); mocks.findMany.mockResolvedValue([]);
    await expect(readDealDeskDraft(actor, draft.id)).rejects.toMatchObject({ status: 404 });
    await listDealDrafts(actor, "customer-1");
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: draft.id, organizationId: "test-org", ownerUserId: actor.id });
    expect(mocks.findMany.mock.calls[0][0].where).toEqual({ organizationId: "test-org", ownerUserId: actor.id, customerId: "customer-1" });
  });
  it("creates a durable draft with all supplied working terms", async () => {
    mocks.findUnique.mockResolvedValue(null); mocks.create.mockImplementation(({ data }) => data);
    const saved = await saveDealDeskDraft(actor, draft);
    expect(saved.snapshot).toEqual(draft.snapshot);
    expect(saved.ownerUserId).toBe(actor.id);
  });
  it("saves a selected vehicle before the customer is linked, then attaches both to the same draft", async () => {
    const working = { ...draft, pathway: "lease-to-own", snapshot: { "desk:identity": { vehicleId: "vehicle-1", customerId: "" } } };
    mocks.findUnique.mockResolvedValue(null);
    mocks.create.mockImplementation(({ data }) => data);
    identities.vehicle.mockResolvedValue({ inventoryUnitId: "inventory-1" });
    const saved = await saveDealDeskDraft(actor, working);
    expect(saved).toMatchObject({ id: working.id, customerId: null, snapshot: working.snapshot });
    expect(identities.vehicle).toHaveBeenCalledWith(actor, "vehicle-1", expect.anything());
    expect(identities.upsert).not.toHaveBeenCalled();
    mocks.findUnique.mockResolvedValue({ ...saved, revision: 1 });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    identities.customer.mockResolvedValue({ name: "Shared customer" });
    await saveDealDeskDraft(actor, { ...working, revision: 1, customerId: "customer-1", snapshot: { "desk:identity": { vehicleId: "vehicle-1", customerId: "customer-1" } } });
    expect(identities.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { draftId: working.id }, update: expect.objectContaining({ customerId: "customer-1", vehicleId: "vehicle-1", inventoryUnitId: "inventory-1" })
    }));
  });
  it("does not let vehicle-only drafts bypass vehicle access or proceed as sold", async () => {
    const working = { ...draft, snapshot: { "desk:identity": { vehicleId: "vehicle-1" } } };
    mocks.findUnique.mockResolvedValue(null);
    identities.vehicle.mockRejectedValueOnce(new Error("Choose an active canonical vehicle."));
    await expect(saveDealDeskDraft(actor, working)).rejects.toThrow("Choose an active canonical vehicle.");
    await expect(saveDealDeskDraft(actor, { ...working, status: "SOLD" })).rejects.toThrow("Use the sales or completion workflow");
    expect(identities.upsert).not.toHaveBeenCalled();
  });
  it("does not allow another account to overwrite a draft", async () => {
    mocks.findUnique.mockResolvedValue({ organizationId: "test-org", ownerUserId: "other-staff" });
    await expect(saveDealDeskDraft(actor, draft)).rejects.toMatchObject({ status: 404 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
  it("rejects stale edits instead of overwriting newer progress", async () => {
    mocks.findUnique.mockResolvedValue({ organizationId: "test-org", ownerUserId: actor.id });
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await expect(saveDealDeskDraft(actor, { ...draft, revision: 1 })).rejects.toMatchObject({ status: 409 });
  });
  it("prevents ordinary draft saves from bypassing preserved final paperwork or an unwind review", async () => {
    mocks.findUnique.mockResolvedValue({ organizationId: "test-org", ownerUserId: actor.id, pathway: "bhph", snapshot: { jackets: { bhph: "jacket-1" } } });
    mocks.preserved.mockResolvedValue({ id: "jacket-1" });
    await expect(saveDealDeskDraft(actor, draft)).rejects.toMatchObject({ status: 409 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
  it("saves corrections on the same pending draft but refuses a different vehicle or ordinary status change", async () => {
    const statusHistory = [{ from: "SOLD", to: "PENDING", action: "MOVE_PENDING" }];
    const current = { ...draft, organizationId: "test-org", ownerUserId: actor.id, status: "PENDING", statusHistory, customerId: null, dealNumber: 1234 };
    mocks.findUnique.mockResolvedValue(current);
    mocks.findUniqueOrThrow.mockResolvedValue(current);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    await expect(saveDealDeskDraft(actor, { ...draft, vehicleReference: "Different vehicle" })).rejects.toMatchObject({ status: 422 });
    await expect(saveDealDeskDraft(actor, { ...draft, status: "LOST" })).rejects.toMatchObject({ status: 409 });
    await expect(saveDealDeskDraft(actor, { ...draft, snapshot: { ...draft.snapshot, jackets: { bhph: "packet-from-another-deal" } } })).rejects.toMatchObject({ status: 422 });
    await expect(saveDealDeskDraft(actor, { ...draft, snapshot: { ...draft.snapshot, "bhph:vehicleFacts": { stockNumber: "Different stock" } } })).rejects.toMatchObject({ status: 422 });
    const snapshot = { "bhph:terms": { salePrice: "$14500" } };
    await expect(saveDealDeskDraft({ ...actor, dealStatusRestricted: true }, { ...draft, snapshot })).resolves.toMatchObject({ dealNumber: 1234 });
    expect(mocks.updateMany).toHaveBeenCalledOnce();
    expect(mocks.updateMany.mock.calls[0][0].data).toMatchObject({ status: "PENDING", snapshot, statusHistory: [...statusHistory, expect.objectContaining({ action: "CORRECTIONS_SAVED", actorId: actor.id })] });
  });
  it("rejects oversized snapshots, invalid pathways and missing working data", async () => {
    await expect(saveDealDeskDraft(actor, { ...draft, pathway: "unknown" })).rejects.toMatchObject({ status: 400 });
    await expect(saveDealDeskDraft(actor, { ...draft, snapshot: null })).rejects.toMatchObject({ status: 400 });
    await expect(saveDealDeskDraft(actor, { ...draft, snapshot: { content: "x".repeat(513 * 1024) } })).rejects.toMatchObject({ status: 413 });
  });
  it("does not store full credit identifiers in a saved draft", () => {
    expect(sanitizeDealDraftSnapshot({ fields: { "bhph:SSN / ITIN:0": "sensitive", "bhph:Year:0": "2010" }, applicant: { ssn: "sensitive", employer: "Employer" } })).toEqual({ fields: { "bhph:Year:0": "2010" }, applicant: { employer: "Employer" } });
  });
  it("defaults existing working data to a working deal and records status attribution", async () => {
    mocks.findUnique.mockResolvedValue(null); mocks.create.mockImplementation(({ data }) => data);
    const saved = await saveDealDeskDraft(actor, draft);
    expect(saved.status).toBe("IN_PROGRESS");
    expect(saved.statusHistory).toEqual([expect.objectContaining({ from: null, to: "IN_PROGRESS", actorId: actor.id })]);
  });
  it("preserves a saved disposition when an older client does not send status", async () => {
    mocks.findUnique.mockResolvedValue({ organizationId: "test-org", ownerUserId: actor.id, status: "SOLD", statusHistory: [] });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    await saveDealDeskDraft(actor, { ...draft, revision: 1 });
    expect(mocks.updateMany.mock.calls[0][0].data.status).toBe("SOLD");
    expect(mocks.updateMany.mock.calls[0][0].data.statusHistory).toBeUndefined();
  });
  it("appends server-owned history when a disposition changes", async () => {
    const history = [{ from: null, to: "IN_PROGRESS", actorId: actor.id, at: "2026-10-03T00:00:00Z" }];
    mocks.findUnique.mockResolvedValue({ organizationId: "test-org", ownerUserId: actor.id, status: "IN_PROGRESS", statusHistory: history });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    await saveDealDeskDraft(actor, { ...draft, status: "LOST", statusHistory: ["forged"] });
    expect(mocks.updateMany.mock.calls[0][0].data.statusHistory).toEqual([history[0], expect.objectContaining({ from: "IN_PROGRESS", to: "LOST", actorId: actor.id })]);
  });
  it("rejects unsupported status and filter values", async () => {
    await expect(saveDealDeskDraft(actor, { ...draft, status: "UNKNOWN" })).rejects.toMatchObject({ status: 400 });
    for (const query of ["status=UNKNOWN", "pathway=UNKNOWN", "page=-1"]) await expect(listSavedDealLibrary(actor, new URLSearchParams(query))).rejects.toMatchObject({ status: 400 });
  });
  it("searches scoped, paginated summaries with category counts", async () => {
    mocks.findMany.mockResolvedValue([{ id: draft.id }]); mocks.count.mockResolvedValue(80); mocks.groupBy.mockResolvedValue([{ status: "SOLD", _count: { _all: 80 } }]);
    const result = await listSavedDealLibrary(actor, new URLSearchParams("search=Buyer&status=SOLD&pathway=bhph&page=2"));
    expect(result).toMatchObject({ total: 80, page: 2, pages: 4, counts: { SOLD: 80 } });
    expect(mocks.findMany.mock.calls[0][0]).toMatchObject({ skip: 25, take: 25, where: { organizationId: "test-org", ownerUserId: actor.id, pathway: "bhph", status: "SOLD", OR: expect.any(Array) } });
    expect(mocks.groupBy.mock.calls[0][0].where.status).toBeUndefined();
    expect(mocks.findMany.mock.calls[0][0].select.snapshot).toBeUndefined();
  });
});

describe("archive duplicate draft", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findFirst.mockResolvedValue({ status: "IN_PROGRESS", statusHistory: [], revision: 3 });
    mocks.count.mockResolvedValue(0);
    mocks.updateMany.mockResolvedValue({ count: 1 });
  });
  it("archives with attribution and revision protection without replacing documents or the snapshot", async () => {
    await expect(archiveDuplicateDealDraft(actor, { id: draft.id, revision: 3 })).resolves.toMatchObject({ status: "ARCHIVED" });
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: draft.id, organizationId: "test-org", ownerUserId: actor.id });
    const update = mocks.updateMany.mock.calls[0][0];
    expect(update.where).toMatchObject({ revision: 3, status: "IN_PROGRESS", ownerUserId: actor.id });
    expect(update.data).toEqual({ status: "ARCHIVED", revision: { increment: 1 }, statusHistory: [expect.objectContaining({ actorId: actor.id, from: "IN_PROGRESS", to: "ARCHIVED", reason: "Duplicate deal archived" })] });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("denies unauthenticated, inaccessible and changed drafts", async () => {
    await expect(archiveDuplicateDealDraft(null, { id: draft.id, revision: 3 })).rejects.toMatchObject({ status: 401 });
    mocks.findFirst.mockResolvedValueOnce(null);
    await expect(archiveDuplicateDealDraft(actor, { id: draft.id, revision: 3 })).rejects.toMatchObject({ status: 404 });
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await expect(archiveDuplicateDealDraft(actor, { id: draft.id, revision: 3 })).rejects.toMatchObject({ status: 409 });
  });
  it("prevents hiding active vehicle assignments or completed sales", async () => {
    mocks.count.mockResolvedValueOnce(1);
    await expect(archiveDuplicateDealDraft(actor, { id: draft.id, revision: 3 })).rejects.toThrow("active vehicle assignment");
    mocks.findFirst.mockResolvedValueOnce({ status: "SOLD" });
    await expect(archiveDuplicateDealDraft(actor, { id: draft.id, revision: 3 })).rejects.toMatchObject({ status: 409 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
  it("does not add repeated archive history or accept missing revisions", async () => {
    mocks.findFirst.mockResolvedValue({ status: "ARCHIVED" });
    await expect(archiveDuplicateDealDraft(actor, { id: draft.id, revision: 2 })).resolves.toMatchObject({ status: "ARCHIVED" });
    await expect(archiveDuplicateDealDraft(actor, { id: draft.id })).rejects.toMatchObject({ status: 409 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
