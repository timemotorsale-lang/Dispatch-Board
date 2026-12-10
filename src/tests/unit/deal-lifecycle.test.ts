import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
const mocks = vi.hoisted(() => ({ transaction: vi.fn(), draft: vi.fn(), jacket: vi.fn(), jacketMatches: vi.fn(), draftUpdate: vi.fn(), draftSnapshot: vi.fn(), jacketLock: vi.fn(), jacketUpdate: vi.fn(), jacketExisting: vi.fn(), jacketCreate: vi.fn(), packetCreate: vi.fn(), version: vi.fn(), audit: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock("@/server/document-library/storage-config", () => ({ resolveDocumentStorageRuntimeFromEnv: () => ({ organizationId: "test-org" }) }));
import { updateSalesDocumentJacket } from "@/server/sales-documents/service";
import { manageDealLifecycle } from "@/server/sales-documents/deal-lifecycle";
const actor = (roles = ["Manager"]): AuthenticatedUser => ({ id: "staff-1", name: "Staff", email: "staff@test.local", isActive: true, roles, duties: { direct: [], roleDefaults: [], all: [] } });
const request = (action = "FINISH") => ({ action, id: "draft-1", jacketId: "jacket-1", revision: 3, jacketRevision: 5, note: "Reviewed with the customer." });
let draft: { id: string; dealNumber: number; status: string; revision: number; pathway: string; customerId: string; customerName: string; vehicleReference: string; snapshot: unknown; statusHistory: unknown[] };
let jacket: { id: string; organizationId: string; packetId: string; pathway: string; customerId: string; customerName: string; vehicleReference: string; state: string; revision: number; requirements: unknown[]; versions: Array<{ version: number; disposition: string; phase: string; finalizedAt: Date; snapshot?: unknown }>; packet: { documents: unknown[]; auditEvents: unknown[] }; updatedAt: Date };
describe("existing-deal lifecycle transaction", () => {
  it("keeps a saved vehicle-only draft from being marked sold until its shared customer is linked", async () => {
    Object.assign(draft, { status: "IN_PROGRESS", customerId: null, customerName: "Typed customer", snapshot: { "desk:identity": { vehicleId: "vehicle-1" } } });
    await expect(manageDealLifecycle(actor(), { ...request("MARK_SOLD"), jacketId: "" })).rejects.toThrow("Link a shared CRM customer");
    expect(mocks.draftUpdate).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.resetAllMocks();
    draft = { id: "draft-1", dealNumber: 1234, status: "SOLD", revision: 3, pathway: "lease-to-own", customerId: "buyer-1", customerName: "Buyer", vehicleReference: "Vehicle", snapshot: { jackets: { "lease-to-own": "jacket-1" } }, statusHistory: [] };
    jacket = { id: "jacket-1", organizationId: "test-org", packetId: "packet-1", pathway: "lease-to-own", customerId: "buyer-1", customerName: "Buyer", vehicleReference: "Vehicle", state: "WORKING", revision: 5, requirements: [], versions: [], packet: { documents: [], auditEvents: [] }, updatedAt: new Date() };
    mocks.jacketMatches.mockResolvedValue([]);
    mocks.draft.mockImplementation(async () => structuredClone(draft)); mocks.jacket.mockImplementation(async () => structuredClone(jacket));
    mocks.draftUpdate.mockImplementation(async ({ data }) => { Object.assign(draft, { status: data.status ?? draft.status, statusHistory: data.statusHistory, revision: draft.revision + 1 }); return { count: 1 }; });
    mocks.draftSnapshot.mockImplementation(async ({ data }) => Object.assign(draft, data));
    mocks.jacketExisting.mockResolvedValue(null);
    mocks.jacketCreate.mockImplementation(async ({ data }) => { Object.assign(jacket, data, { state: "WORKING", revision: 1 }); return structuredClone(jacket); });
    mocks.jacketLock.mockImplementation(async () => { jacket.revision += 1; return { count: 1 }; });
    mocks.jacketUpdate.mockImplementation(async ({ data }) => Object.assign(jacket, data));
    mocks.version.mockImplementation(async ({ data }) => jacket.versions.unshift({ ...data, finalizedAt: new Date() }));
    mocks.transaction.mockImplementation(async run => {
      const before = structuredClone({ draft, jacket });
      try { return await run({ dealDeskDraft: { findFirst: mocks.draft, findMany: async () => [draft], updateMany: mocks.draftUpdate, update: mocks.draftSnapshot }, salesDocumentJacket: { findFirst: mocks.jacket, findMany: mocks.jacketMatches, findUnique: mocks.jacketExisting, create: mocks.jacketCreate, updateMany: mocks.jacketLock, update: mocks.jacketUpdate }, documentLibraryPacket: { create: mocks.packetCreate }, salesDocumentPacketVersion: { create: mocks.version }, documentLibraryAuditEvent: { create: mocks.audit } }); }
      catch (error) { draft = before.draft; jacket = before.jacket; throw error; }
    });
  });
  it("finalizes paperwork on the existing sold lease without changing its pathway", async () => {
    await expect(manageDealLifecycle(actor(["Sales"]), request())).resolves.toMatchObject({ id: "draft-1", jacketId: "jacket-1", status: "SOLD", state: "CLOSED" });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(draft.pathway).toBe("lease-to-own"); expect(jacket.versions).toHaveLength(1);
    await manageDealLifecycle(actor(), request());
    expect(mocks.version).toHaveBeenCalledTimes(1);
    expect(mocks.draft.mock.calls[0][0].where).toMatchObject({ ownerUserId: "staff-1", organizationId: "test-org" });
  });
  it("completes recorded sales with missing proofs without treating them as verified", async () => {
    jacket.requirements = [
      { id: "lease-agreement", label: "Signed lease", phase: "CLOSING", required: true, signed: true },
      { id: "funding-proof", label: "Funding proof", phase: "CLOSING", required: true, signed: false },
    ];
    await expect(updateSalesDocumentJacket(actor(), jacket.id, { action: "FINALIZE", revision: 5, completionMode: "recorded-sale" })).rejects.toThrow("Signed lease");
    expect(jacket.state).toBe("WORKING");
    await expect(manageDealLifecycle(actor(["Sales"]), request())).resolves.toMatchObject({ state: "CLOSED", status: "SOLD" });
    expect(mocks.version.mock.calls[0][0].data.snapshot).toMatchObject({
      completionMode: "recorded-sale", unreviewedChecklistItems: ["lease-agreement", "funding-proof"], documents: [],
      checklist: expect.arrayContaining([expect.objectContaining({ id: "lease-agreement", ready: false }), expect.objectContaining({ id: "funding-proof", ready: false })])
    });
    expect(mocks.audit.mock.calls.some(([arg]) => arg.data.action === "DEAL_MILESTONE_RECORDED")).toBe(false);
  });
  it("retains valid preserved document IDs even when older snapshots lack a documents list", async () => {
    jacket.state = "CLOSED";
    const version = { disposition: "CLOSED", phase: "CLOSING", finalizedAt: new Date() };
    jacket.versions = [
      { ...version, version: 3, snapshot: { documents: [{ id: "preserved-proof" }, null, { id: "preserved-proof" }] } },
      { ...version, version: 2, snapshot: null },
      { ...version, version: 1 },
    ];
    await expect(updateSalesDocumentJacket(actor(), jacket.id, { action: "NOTE", revision: 5, note: "Paperwork checked." }))
      .resolves.toMatchObject({ state: "CLOSED", preservedDocumentIds: ["preserved-proof"] });
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("completes an existing funding-pending sale without verifying funds or replacing the original version", async () => {
    draft.pathway = jacket.pathway = "finance";
    draft.snapshot = { jackets: { finance: jacket.id } };
    jacket.state = "DELIVERED_FUNDING_PENDING";
    jacket.requirements = [{ id: "funding-proof", label: "Funding proof", phase: "CLOSING", required: true, signed: false }];
    jacket.versions = [{ version: 1, disposition: "DELIVERED_FUNDING_PENDING", phase: "CLOSING", finalizedAt: new Date() }];
    await expect(manageDealLifecycle(actor(["Sales"]), request())).resolves.toMatchObject({ state: "CLOSED", status: "SOLD" });
    expect(jacket.versions.map(version => version.disposition)).toEqual(["CLOSED", "DELIVERED_FUNDING_PENDING"]);
  });
  it("lets the owner record a short explanation on closed paperwork without reopening the packet", async () => {
    jacket.state = "CLOSED";
    jacket.requirements = [{ id: "lease-agreement", label: "Signed lease", phase: "CLOSING", required: true, signed: true }];
    const saved = await updateSalesDocumentJacket(actor(["Sales"]), jacket.id, {
      action: "SAVE_SOLD_PAPERWORK_NOTE", draftId: draft.id, requirementId: "lease-agreement", revision: 5, note: "  Waiting for the original.  ",
    });
    expect(saved).toMatchObject({ state: "CLOSED", revision: 6, checklist: expect.arrayContaining([
      expect.objectContaining({ id: "lease-agreement", ready: false, paperworkNote: { by: "staff-1", at: expect.any(String), note: "Waiting for the original." } }),
    ]) });
    expect(mocks.draft.mock.calls[0][0].where).toMatchObject({ organizationId: "test-org", ownerUserId: "staff-1", status: "SOLD" });
    expect(mocks.version).not.toHaveBeenCalled();
    expect(mocks.draftUpdate).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: "PAPERWORK_NOTE_SAVED" }) }));
  });
  it("rejects late paperwork actions on another deal, a stale revision, or an unwind hold", async () => {
    jacket.state = "CLOSED";
    jacket.requirements = [{ id: "funding-proof", label: "Payment proof", phase: "CLOSING", required: true, signed: false }];
    const body = { action: "REVIEW_PAPERWORK_PAYMENT", draftId: draft.id, checked: true, revision: 5 };
    await expect(updateSalesDocumentJacket(actor(["Sales"]), jacket.id, { ...body, revision: 4 })).rejects.toMatchObject({ status: 409 });
    const mismatch = { ...draft, snapshot: { jackets: { "lease-to-own": "other-packet" } } };
    mocks.draft.mockResolvedValueOnce(mismatch);
    await expect(updateSalesDocumentJacket(actor(["Sales"]), jacket.id, body)).rejects.toMatchObject({ status: 409 });
    jacket.state = "UNWIND_PENDING";
    await expect(updateSalesDocumentJacket(actor(["Sales"]), jacket.id, body)).rejects.toMatchObject({ status: 409 });
    expect(mocks.jacketUpdate).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("creates and closes one jacket in the same action when the recorded sale has none", async () => {
    draft.snapshot = {};
    const action = { action: "FINISH", id: draft.id, revision: 3 };
    const completed = await manageDealLifecycle(actor(["Sales"]), action);
    expect(completed).toMatchObject({ state: "CLOSED", status: "SOLD" });
    expect(draft.snapshot).toMatchObject({ jackets: { "lease-to-own": completed.jacketId } });
    await expect(manageDealLifecycle(actor(["Sales"]), action)).resolves.toEqual(completed);
    expect(mocks.jacketCreate).toHaveBeenCalledTimes(1);
    expect(mocks.version).toHaveBeenCalledTimes(1);
  });
  it("keeps the finance funding-pending exception restricted to managers with a reason", async () => {
    draft.pathway = jacket.pathway = "finance";
    draft.snapshot = { jackets: { finance: jacket.id } };
    jacket.requirements = [{ id: "funding-proof", label: "Payment / funding proof", phase: "CLOSING", required: true, signed: false }];
    const pending = { ...request(), disposition: "DELIVERED_FUNDING_PENDING" };
    await expect(manageDealLifecycle(actor(["Sales"]), pending)).rejects.toMatchObject({ status: 403 });
    await expect(manageDealLifecycle(actor(), { ...pending, note: "" })).rejects.toThrow("why delivery is permitted");
    await expect(manageDealLifecycle(actor(), pending)).resolves.toMatchObject({ state: "DELIVERED_FUNDING_PENDING", revision: 4 });
    expect(jacket.versions).toHaveLength(1);
  });
  it("rejects stale revisions and unrelated packets before writing", async () => {
    await expect(manageDealLifecycle(actor(), { ...request(), revision: 2 })).rejects.toMatchObject({ status: 409 });
    draft.snapshot = { jackets: { "lease-to-own": "another-jacket" } };
    await expect(manageDealLifecycle(actor(), request())).rejects.toMatchObject({ status: 409 });
    expect(mocks.draftUpdate).not.toHaveBeenCalled();
  });
  it("rejects a different vehicle or ambiguous references before preparing paperwork", async () => {
    jacket.vehicleReference = "Another vehicle for the same buyer";
    await expect(manageDealLifecycle(actor(), request())).rejects.toThrow("does not match");
    draft.snapshot = { references: { active: "one", alternate: "two" } };
    mocks.jacketMatches.mockResolvedValue([jacket, { ...jacket, id: "jacket-2" }]);
    await expect(manageDealLifecycle(actor(), { action: "PREPARE_PAPERWORK", id: draft.id, revision: draft.revision })).rejects.toThrow("Multiple packets");
    expect(mocks.draftUpdate).not.toHaveBeenCalled();
  });
  it("rejects conflicting VINs even when the customer and display label match", async () => {
    draft.snapshot = { jackets: { "lease-to-own": jacket.id }, "lease-to-own:vehicleFacts": { vin: "1HGCM82633A004352" } };
    Object.assign(jacket, { vin: "1HGCM82633A004353" });
    await expect(manageDealLifecycle(actor(), request())).rejects.toThrow("VIN");
    expect(mocks.draftUpdate).not.toHaveBeenCalled();
  });
  it("validates and relinks an existing canonical packet instead of creating another one", async () => {
    draft.snapshot = {};
    const canonical = { ...jacket, dealReference: draft.id };
    mocks.jacketMatches.mockResolvedValue([{ ...canonical, customerId: "different-buyer" }]);
    const prepare = { action: "PREPARE_PAPERWORK", id: draft.id, revision: draft.revision };
    await expect(manageDealLifecycle(actor(), prepare)).rejects.toThrow("does not match");
    mocks.jacketMatches.mockResolvedValue([canonical]);
    await expect(manageDealLifecycle(actor(), prepare)).resolves.toMatchObject({ jacketId: jacket.id, revision: 4 });
    expect(mocks.jacketMatches.mock.calls[0][0].where.dealReference.in).toContain(draft.id);
    expect(mocks.jacketCreate).not.toHaveBeenCalled();
  });
  it("writes the recovered canonical link when finishing without a saved draft link", async () => {
    draft.snapshot = {};
    mocks.jacketMatches.mockResolvedValue([{ ...jacket, dealReference: draft.id }]);
    await expect(manageDealLifecycle(actor(), request())).resolves.toMatchObject({ jacketId: jacket.id, state: "CLOSED" });
    expect(mocks.draftUpdate.mock.calls[0][0].data.snapshot).toMatchObject({ jackets: { "lease-to-own": jacket.id } });
    expect(mocks.jacketCreate).not.toHaveBeenCalled();
  });
  it("requires manager permission and a reason to reopen, preserving original signed versions", async () => {
    jacket.state = "CLOSED"; draft.status = "SOLD"; jacket.versions = [{ version: 1, disposition: "CLOSED", phase: "CLOSING", finalizedAt: new Date("2026-10-15T18:00:00Z") }];
    await expect(manageDealLifecycle(actor(["Sales"]), request("REOPEN"))).rejects.toMatchObject({ status: 403 });
    await expect(manageDealLifecycle(actor(), { ...request("REOPEN"), note: " " })).rejects.toMatchObject({ status: 400 });
    await expect(manageDealLifecycle(actor(), request("REOPEN"))).resolves.toMatchObject({ status: "SOLD", state: "WORKING" });
    expect(jacket.versions).toHaveLength(1); expect(mocks.version).not.toHaveBeenCalled();
  });
  it("requests unwind review without confirming a refund or removing the original packet", async () => {
    jacket.state = "CLOSED"; draft.status = "SOLD";
    const unwind = { ...request("REQUEST_UNWIND"), confirmed: true };
    await expect(manageDealLifecycle(actor(["Finance"]), unwind)).rejects.toMatchObject({ status: 403 });
    await expect(manageDealLifecycle(actor(["General Manager"]), { ...unwind, confirmed: false })).rejects.toMatchObject({ status: 400 });
    await expect(manageDealLifecycle(actor(["General Manager"]), unwind)).resolves.toMatchObject({ state: "UNWIND_PENDING", status: "PENDING" });
    expect(mocks.audit.mock.calls[0][0].data.note).toContain("No funds were reversed");
    await expect(manageDealLifecycle(actor(), { ...request(), revision: 4, jacketRevision: 6 })).rejects.toMatchObject({ status: 409 });
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("moves a finalized sale to Pending with permission and confirmation, preserving the original version", async () => {
    draft.snapshot = { jackets: { "lease-to-own": jacket.id }, "desk:soldVehicleId": "vehicle-1" };
    jacket.state = "CLOSED";
    const originalDate = "2026-10-15T18:00:00.000Z";
    jacket.versions = [{ version: 1, disposition: "CLOSED", phase: "CLOSING", finalizedAt: new Date(originalDate) }];
    draft.statusHistory = [{ from: "IN_PROGRESS", to: "SOLD", at: originalDate }];
    const move = { ...request("MOVE_PENDING"), confirmed: true };
    await expect(manageDealLifecycle(actor(), { ...move, confirmed: false })).rejects.toMatchObject({ status: 400 });
    await expect(manageDealLifecycle({ ...actor(["Sales"]), dealStatusRestricted: true }, move)).rejects.toMatchObject({ status: 403 });
    await expect(manageDealLifecycle(actor(), { ...move, jacketRevision: 4 })).rejects.toMatchObject({ status: 409 });
    expect(mocks.draftUpdate).not.toHaveBeenCalled();
    await expect(manageDealLifecycle(actor(["Sales"]), move)).resolves.toMatchObject({ id: draft.id, status: "PENDING", state: "WORKING" });
    expect(draft.dealNumber).toBe(1234);
    expect(jacket.versions).toHaveLength(1);
    expect(draft.statusHistory.at(-1)).toMatchObject({ from: "SOLD", to: "PENDING", effectiveAt: originalDate, reason: move.note });
    await expect(manageDealLifecycle(actor(), move)).rejects.toMatchObject({ status: 409 });

    const sold = { ...request("MARK_SOLD"), revision: 4, confirmed: true };
    await expect(manageDealLifecycle(actor(["Sales"]), sold)).rejects.toThrow("save the corrected details");
    draft.statusHistory.push({ from: "PENDING", to: "PENDING", action: "CORRECTIONS_SAVED" });
    await expect(manageDealLifecycle(actor(["Sales"]), { ...sold, confirmed: false })).rejects.toMatchObject({ status: 400 });
    await expect(manageDealLifecycle(actor(["Sales"]), sold)).resolves.toMatchObject({ id: draft.id, status: "SOLD", state: "WORKING" });
    expect(draft.statusHistory.at(-1)).toMatchObject({ effectiveAt: originalDate });
    expect(jacket.versions).toHaveLength(1);
  });
  it("lets the deal owner move an unfinalized sale to pending without creating a packet", async () => {
    draft.snapshot = { "desk:soldVehicleId": "vehicle-1" };
    await expect(manageDealLifecycle(actor(["Sales"]), { ...request("MOVE_PENDING"), jacketId: undefined, confirmed: true })).resolves.toMatchObject({ status: "PENDING", jacketId: null });
    expect(mocks.jacketCreate).not.toHaveBeenCalled();
  });
  it("rejects an unconfirmed, impossible or stale sold date and records the old and new dates without changing status", async () => {
    draft.snapshot = {};
    draft.statusHistory = [{ from: "IN_PROGRESS", to: "SOLD", at: "2025-04-03T18:00:00.000Z" }];
    const change = { id: draft.id, revision: 3, action: "CORRECT_DEAL_DATE", field: "SOLD", previousDate: "2025-04-03", businessDate: "2025-04-02", note: "Corrected from the signed agreement.", confirmed: true };
    await expect(manageDealLifecycle(actor(["Sales"]), { ...change, confirmed: false })).rejects.toMatchObject({ status: 400 });
    await expect(manageDealLifecycle(actor(["Sales"]), { ...change, businessDate: "2025-02-30" })).rejects.toMatchObject({ status: 400 });
    await expect(manageDealLifecycle(actor(["Sales"]), { ...change, previousDate: "2025-04-01" })).rejects.toMatchObject({ status: 409 });
    expect(mocks.draftUpdate).not.toHaveBeenCalled();
    await expect(manageDealLifecycle(actor(["Sales"]), change)).resolves.toMatchObject({ status: "SOLD", businessDate: "2025-04-02" });
    expect(draft.statusHistory.at(-1)).toMatchObject({ action: "CORRECT_DEAL_DATE", field: "SOLD", previousDate: "2025-04-03", businessDate: "2025-04-02", actorId: "staff-1" });
  });
  it("rolls back re-marking Sold if inventory resolves to a different vehicle", async () => {
    draft.status = "PENDING";
    draft.snapshot = { "desk:soldVehicleId": "original-vehicle" };
    draft.statusHistory = [{ action: "MOVE_PENDING", from: "SOLD", to: "PENDING" }, { action: "CORRECTIONS_SAVED", from: "PENDING", to: "PENDING" }];
    mocks.draft.mockResolvedValueOnce(structuredClone(draft)).mockResolvedValueOnce({ snapshot: { "desk:soldVehicleId": "different-vehicle" } });
    await expect(manageDealLifecycle(actor(["Sales"]), { ...request("MARK_SOLD"), jacketId: undefined, confirmed: true })).rejects.toThrow("original vehicle");
    expect(draft.status).toBe("PENDING");
    expect(draft.revision).toBe(3);
  });
  it("allows a manager to escalate a correction to unwind and prevents restoring it as sold", async () => {
    const manager = actor(["General Manager"]);
    draft.status = "PENDING";
    draft.statusHistory = [{ action: "MOVE_PENDING", from: "SOLD", to: "PENDING" }, { action: "CORRECTIONS_SAVED", from: "PENDING", to: "PENDING" }];
    jacket.versions = [{ version: 1, disposition: "CLOSED", phase: "CLOSING", finalizedAt: new Date() }];
    await expect(updateSalesDocumentJacket(manager, jacket.id, { action: "FINALIZE", revision: 5 })).rejects.toThrow("mark the linked deal Sold");
    await expect(updateSalesDocumentJacket(manager, jacket.id, { action: "REQUEST_UNWIND", revision: 5 })).rejects.toThrow("linked deal's status menu");
    expect(mocks.jacketLock).not.toHaveBeenCalled();
    await expect(manageDealLifecycle(manager, { ...request("REQUEST_UNWIND"), confirmed: true })).resolves.toMatchObject({ state: "UNWIND_PENDING" });
    await expect(manageDealLifecycle(manager, { ...request("MARK_SOLD"), revision: 4, confirmed: true })).rejects.toThrow("An unwind review is pending");
    expect(jacket.versions).toHaveLength(1);
  });
  it("keeps the original close date when recording sold status on an already closed packet", async () => {
    draft.status = "IN_PROGRESS";
    jacket.state = "CLOSED"; jacket.versions = [{ version: 1, disposition: "CLOSED", phase: "CLOSING", finalizedAt: new Date("2026-10-15T18:00:00Z") }];
    await manageDealLifecycle(actor(), request("MARK_SOLD"));
    expect(draft.statusHistory[0]).toMatchObject({ effectiveAt: "2026-10-15T18:00:00.000Z" });
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it.each(["lease-to-own", "retail-sale"])("marks an existing %s deal sold even when no packet exists, without finalizing anything", async pathway => {
    draft.pathway = pathway;
    draft.status = "IN_PROGRESS"; draft.snapshot = {};
    await expect(manageDealLifecycle(actor(["Sales"]), { action: "MARK_SOLD", id: draft.id, revision: 3 })).resolves.toMatchObject({ id: draft.id, jacketId: null, status: "SOLD", state: null });
    expect(draft.status).toBe("SOLD"); expect(mocks.version).not.toHaveBeenCalled(); expect(mocks.jacketLock).not.toHaveBeenCalled();
    await manageDealLifecycle(actor(), { action: "MARK_SOLD", id: draft.id, revision: 3 });
    expect(mocks.draftUpdate).toHaveBeenCalledTimes(1);
  });
  it("marks a deal sold without checking signatures or completing funding", async () => {
    draft.status = "IN_PROGRESS"; jacket.state = "DELIVERED_FUNDING_PENDING";
    jacket.requirements = [{ id: "lease", label: "Signed lease", phase: "CLOSING", required: true, signed: true }];
    await expect(manageDealLifecycle(actor(), request("MARK_SOLD"))).resolves.toMatchObject({ status: "SOLD", state: "DELIVERED_FUNDING_PENDING" });
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("creates and links one paperwork jacket on the existing sold deal", async () => {
    draft.snapshot = {}; mocks.jacket.mockImplementation(async () => structuredClone(jacket));
    const result = await manageDealLifecycle(actor(), { action: "PREPARE_PAPERWORK", id: draft.id, revision: 3 });
    expect(result.id).toBe("draft-1"); expect(result.status).toBe("SOLD"); expect(result.jacketId).toBe(jacket.id);
    expect(draft.snapshot).toMatchObject({ jackets: { "lease-to-own": jacket.id } });
    await manageDealLifecycle(actor(), { action: "PREPARE_PAPERWORK", id: draft.id, revision: 4 });
    expect(mocks.packetCreate).toHaveBeenCalledTimes(1); expect(mocks.jacketCreate).toHaveBeenCalledTimes(1);
    expect(mocks.jacketCreate.mock.calls[0][0].data.dealNumber).toBe("1234");
  });
});
