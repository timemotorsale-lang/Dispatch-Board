import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INVENTORY_FORMS } from "@/lib/inventory-forms-catalog";
import { parseFormsAction } from "@/server/inventory-forms/domain";

const db = vi.hoisted(() => ({
  inventoryUnit: { findMany: vi.fn(), findFirst: vi.fn() },
  inventoryIntakeRevision: {findFirst:vi.fn()},
  vehicleCapabilityGrant: { findMany: vi.fn() },
  vehicleOperationsFeatureFlag: { findMany: vi.fn() },
  documentLibraryPacketTemplate: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), create: vi.fn(), count: vi.fn() },
  documentLibraryAuditEvent: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), upsert: vi.fn() },
  captureArchiveItem: { findMany: vi.fn(), findFirst: vi.fn() },
  $executeRaw: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: { ...db, $transaction: async (fn: (value: typeof db) => Promise<unknown>) => fn(db) } }));
const archive = vi.hoisted(() => ({ canCaptureForVehicle: vi.fn(), archiveCaptureBatch: vi.fn(), readCaptureFile: vi.fn(), canViewCapturedId: () => false }));
vi.mock("@/server/document-library/capture-archive", () => archive);
vi.mock("@/server/deal-continuity/identities", () => ({ dealOrganization: () => "org-time-motor-sales" }));
import { readInventoryForms, changeInventoryFormsPack, generateInventoryForms, fetchSavedInventoryForms } from "@/server/inventory-forms/service";
const manager: AuthenticatedUser = { id: "manager", name: "Manager", email: "manager@example.test", isActive: true, roles: ["General Manager"], duties: { all: [], roleDefaults: [], direct: [] } };
const unit = {
  id: "cycle", ownerUserId: manager.id, locationId: "store", financialAcquiredAt: new Date("2026-01-01"), closedAt: null, version: 1,
  location: { name: "Store", organizationId: "org-time-motor-sales" },
  vehicle: { id: "vehicle", organizationId: "org-time-motor-sales", year: 2020, make: "Test", model: "Car", color: "Gray", vin: null, stockNumber: "123", version: 1, status: "ACTIVE", mergedIntoVehicleId: null, odometerObservations: [{ reading: 5000, unit: "MILES", status: "ACCEPTED" }] },
};
const ready = INVENTORY_FORMS.find(form => form.status === "ready")!;
const unavailable = INVENTORY_FORMS.find(form => form.status !== "ready")!;
const inputs = { [ready.id]: Object.fromEntries(ready.fields.map(field => [field.key, "Test"])) };
const pack = { action: "create-pack", id: "2c5e0d69-1acb-4dc0-9b85-52f9bb24c970", label: "Test pack", ids: [ready.id] };
beforeEach(() => {
  vi.clearAllMocks();
  archive.canCaptureForVehicle.mockResolvedValue(false);
  db.captureArchiveItem.findMany.mockResolvedValue([]);
  db.inventoryUnit.findMany.mockResolvedValue([unit]);
  db.inventoryUnit.findFirst.mockResolvedValue(null);
  db.inventoryIntakeRevision.findFirst.mockResolvedValue(null);
  db.vehicleCapabilityGrant.findMany.mockResolvedValue([]);
  db.vehicleOperationsFeatureFlag.findMany.mockResolvedValue(["VEHICLE_OPERATIONS_MASTER", "ENTERPRISE_COMMANDS"].map(code => ({ code, mode: "ON", locationId: null, allowedUserIds: [], rolloutPercent: 100, targetAt: null })));
  db.documentLibraryPacketTemplate.findMany.mockResolvedValue([]);
  db.documentLibraryPacketTemplate.findFirst.mockResolvedValue(null);
  db.documentLibraryPacketTemplate.count.mockResolvedValue(0);
  db.documentLibraryAuditEvent.findMany.mockResolvedValue([]);
});
describe("external sources", () => {
  it("does not permit external or secure documents to be rendered as native output", () => {
    const sources = INVENTORY_FORMS.filter(f => f.sourceUrl);
    expect(sources.length).toBeGreaterThan(40);
    for (const f of sources) {
      for (const action of ["render","render-fillable","save"]) {
        expect(() => parseFormsAction({action,ids:[f.id],inputs:{}}), f.id).toThrow();
      }
    }
  });
});

describe("inventory forms server boundaries", () => {
  it("reopens exact archived PDF bytes only through the matching authorized inventory cycle", async () => {
    const id = "b".repeat(64) + "-0";
    const bytes = Buffer.from("%PDF-synthetic archive");
    archive.canCaptureForVehicle.mockResolvedValue(true);
    db.documentLibraryAuditEvent.findFirst.mockResolvedValue({ id: "audit" });
    db.captureArchiveItem.findFirst.mockResolvedValue({ id });
    archive.readCaptureFile.mockResolvedValue({ bytes, contentType: "application/pdf" });
    const result = await fetchSavedInventoryForms(manager, "vehicle", id);
    expect(result).toEqual({ bytes, contentType: "application/pdf" });
    expect(db.documentLibraryAuditEvent.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ subjectId: id, metadata: { path: ["inventoryUnitId"], equals: unit.id } }) }));
    expect(archive.readCaptureFile).toHaveBeenCalledWith(manager, id, false);
    db.documentLibraryAuditEvent.findFirst.mockResolvedValue(null);
    await expect(fetchSavedInventoryForms(manager, "vehicle", id)).rejects.toThrow("unavailable");
    expect(archive.readCaptureFile).toHaveBeenCalledTimes(1);
  });
  it("never substitutes unavailable forms, unknown fields, duplicate IDs or oversized input", () => {
    for (const request of [
      { action: "render", ids: [unavailable.id] },
      { action: "render", ids: [ready.id, ready.id] },
      { action: "render", ids: [ready.id], inputs: { [ready.id]: { attackerField: "not allowed" } } },
      { action: "save", ids: [ready.id], inputs },
    ]) expect(() => parseFormsAction(request)).toThrow();
  });
  it("rejects unknown and merged records before showing data", async () => {
    db.inventoryUnit.findMany.mockResolvedValue([]);
    await expect(readInventoryForms(manager, "other")).rejects.toThrow("unavailable");
    db.inventoryUnit.findMany.mockResolvedValue([{ ...unit, vehicle: { ...unit.vehicle, mergedIntoVehicleId: "other" } }]);
    await expect(readInventoryForms(manager, "vehicle")).rejects.toThrow("unavailable");
  });
  it("blocks anonymous, explicit scoped denial and closed-cycle output", async () => {
    await expect(readInventoryForms(null, "vehicle")).rejects.toThrow("Sign in");
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([{ capability: "INVENTORY_UNIT_VIEW", constraints: {}, effect: "DENY", locationId: "store", validFrom: new Date("2025-01-01"), validTo: null }]);
    await expect(readInventoryForms(manager, "vehicle")).rejects.toThrow("restricted");
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([]);
    db.inventoryUnit.findMany.mockResolvedValue([]);
    db.inventoryUnit.findFirst.mockResolvedValue({ ...unit, closedAt: new Date("2026-12-31") });
    expect((await readInventoryForms(manager, "vehicle")).canRender).toBe(false);
    const output = parseFormsAction({ action: "render", ids: [ready.id], inputs });
    if (!("forms" in output)) throw new Error("Bad fixture");
    await expect(generateInventoryForms(manager, "vehicle", output)).rejects.toThrow("paused");
  });
  it("prefills a direct purchase only within the authorized cycle", async () => {
    db.inventoryIntakeRevision.findFirst.mockResolvedValue({details:{source:"DIRECT_PURCHASE",seller:"Synthetic seller",acquiredOn:"2026-01-01",purchaseCents:123450,reference:"SYN",odometer:123,odometerUnit:"MILES",whereabouts:"Lot",sourceDetails:{source:"DIRECT_PURCHASE",fields:{sellerAddress:"Synthetic address"}}}});
    const model=await readInventoryForms(manager,"vehicle");
    expect(model.defaultInputs["inventory-bill-sale"]).toMatchObject({seller_1:"Synthetic seller",seller_1_address:"Synthetic address",purchase_price:"1234.50"});
    expect(db.inventoryIntakeRevision.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({vehicleId:"vehicle",inventoryUnitId:"cycle",status:"CONFIRMED"})}));
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([{capability:"VEHICLE_OUTPUT_RESTRICTED",constraints:{},effect:"DENY",locationId:"store",validFrom:new Date("2025-01-01"),validTo:null}]);
    const restricted=await readInventoryForms(manager,"vehicle");
    expect(restricted.defaultInputs).toEqual({});
  });
  it("leaves an unverified odometer and financial data unfilled", async () => {
    db.inventoryUnit.findMany.mockResolvedValue([{ ...unit, vehicle: { ...unit.vehicle, odometerObservations: [{ reading: 9999, unit: "MILES", status: "EXCEPTION" }] } }]);
    const result = await readInventoryForms(manager, "vehicle");
    expect(result.context.mileage).toBeNull();
    expect(result.context).not.toHaveProperty("purchasePrice");
    expect(result.canSave).toBe(false);
  });
  it("renders editable copies under the same permissions without archiving viewer edits", async () => {
    const f = INVENTORY_FORMS.find(form => form.id === "intake-summary")!;
    const edit = parseFormsAction({ action: "render-fillable", ids: [f.id], inputs: {} });
    if (!("forms" in edit)) throw new Error("Bad fixture");
    const editable = await generateInventoryForms(manager, "vehicle", edit);
    const flat = await generateInventoryForms(manager, "vehicle", {...edit, action:"render"});
    if (!("bytes" in editable) || !("bytes" in flat)) throw new Error("Missing PDF");
    expect(editable.fingerprint).not.toEqual(flat.fingerprint);
    expect(archive.archiveCaptureBatch).not.toHaveBeenCalled();
    archive.canCaptureForVehicle.mockResolvedValue(true);
    vi.stubEnv("DOCUMENT_LIBRARY_LOCAL_STORAGE_ROOT", "synthetic-private-path");
    try {
      await expect(generateInventoryForms(manager, "vehicle", {...edit, action:"save", requestId:pack.id, fingerprint:editable.fingerprint})).rejects.toThrow("Preview");
      expect(archive.archiveCaptureBatch).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([{ capability: "VEHICLE_OUTPUT_CREATE", constraints: {}, effect: "DENY", locationId: "store", validFrom: new Date("2025-01-01"), validTo: null }]);
    await expect(generateInventoryForms(manager, "vehicle", edit)).rejects.toThrow("paused");
  });
  it("binds preview to identical PDF bytes and source revision", async () => {
    const form = INVENTORY_FORMS.find(form => form.status === "ready" && form.sensitivity === "internal" && form.category !== "Sourcing & appraisal" && form.category !== "Cost & valuation")!;
    const edit = parseFormsAction({ action: "render", ids: [form.id], inputs: { [form.id]: Object.fromEntries(form.fields.map(field => [field.key, "Sample"])) } });
    if (!("forms" in edit)) throw new Error("Bad fixture");
    const first = await generateInventoryForms(manager, "vehicle", edit);
    const second = await generateInventoryForms(manager, "vehicle", edit);
    expect("bytes" in first && Buffer.from(first.bytes!).subarray(0, 5).toString()).toBe("%PDF-");
    expect(first).toEqual(second);
    db.inventoryUnit.findMany.mockResolvedValue([{ ...unit, version: 2 }]);
    const updated = await generateInventoryForms(manager, "vehicle", edit);
    expect(updated).not.toEqual(first);
  });
  it("honors scoped restricted-output denial, and never saves a restricted form to generic capture", async () => {
    const form = INVENTORY_FORMS.find(form => form.status === "ready" && form.sensitivity === "restricted")!;
    const edit = parseFormsAction({ action: "render", ids: [form.id], inputs: { [form.id]: Object.fromEntries(form.fields.map(field => [field.key, "Sample"])) } });
    if (!("forms" in edit)) throw new Error("Bad fixture");
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([{ capability: "VEHICLE_OUTPUT_RESTRICTED", constraints: {}, effect: "DENY", locationId: "store", validFrom: new Date("2025-01-01"), validTo: null }]);
    expect((await readInventoryForms(manager, "vehicle")).unavailable[form.id]).toBeTruthy();
    await expect(generateInventoryForms(manager, "vehicle", edit)).rejects.toThrow("Restricted");
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([]);
    await expect(generateInventoryForms(manager, "vehicle", { ...edit, action: "save", requestId: pack.id, fingerprint: "0".repeat(64) })).rejects.toThrow("owning workflow");
  });
  it("saves a verified unsigned PDF through existing capture and refuses stale previews", async () => {
    const form = INVENTORY_FORMS.find(form => form.status === "ready" && form.sensitivity === "internal" && form.category !== "Sourcing & appraisal" && form.category !== "Cost & valuation")!;
    const edit = parseFormsAction({ action: "render", ids: [form.id], inputs: { [form.id]: Object.fromEntries(form.fields.map(field => [field.key, "Sample"])) } });
    if (!("forms" in edit)) throw new Error("Bad fixture");
    const preview = await generateInventoryForms(manager, "vehicle", edit);
    if (!("bytes" in preview) || !preview.bytes) throw new Error("Missing preview");
    archive.canCaptureForVehicle.mockResolvedValue(true);
    vi.stubEnv("DOCUMENT_LIBRARY_LOCAL_STORAGE_ROOT", "synthetic-private-path");
    const itemId = "a".repeat(64) + "-0";
    archive.archiveCaptureBatch.mockResolvedValue({ items: [{ id: itemId }] });
    db.captureArchiveItem.findFirst.mockResolvedValue({ id: itemId, fileName: "TMS-form.pdf", createdAt: new Date("2026-01-01") });
    db.documentLibraryAuditEvent.upsert.mockImplementation(async ({ create }) => create);
    try {
      const save = { ...edit, action: "save" as const, fingerprint: preview.fingerprint, requestId: pack.id };
      const result = await generateInventoryForms(manager, "vehicle", save);
      expect(result).toMatchObject({ saved: { id: itemId, name: "TMS-form.pdf" } });
      const data = archive.archiveCaptureBatch.mock.calls[0][1] as FormData;
      expect(Buffer.from(await (data.get("file") as File).arrayBuffer())).toEqual(Buffer.from(preview.bytes));
      expect(JSON.parse(String(data.get("manifest")))).toMatchObject({ key: pack.id, requiredVehicleId: "vehicle" });
      expect(db.documentLibraryAuditEvent.upsert.mock.calls[0][0].create.metadata).toMatchObject({ inventoryUnitId: unit.id, templates: [{ id: form.id, revision: form.version }] });
      db.inventoryUnit.findMany.mockResolvedValue([{ ...unit, version: 2 }]);
      await expect(generateInventoryForms(manager, "vehicle", save)).rejects.toThrow("Preview");
      expect(archive.archiveCaptureBatch).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllEnvs(); }
  });
  it("allows only explicit, matching closed cycle internal archive forms; never edits packs", async () => {
    const historical = { ...unit, id: "old-cycle", closedAt: new Date("2026-12-31") };
    db.inventoryUnit.findFirst.mockResolvedValue(historical);
    const model = await readInventoryForms(manager, "vehicle", "old-cycle");
    expect(db.inventoryUnit.findFirst.mock.calls[0][0].where).toEqual({ organizationId: "org-time-motor-sales", vehicleId: "vehicle", id: "old-cycle" });
    expect(model).toMatchObject({ inventoryUnitId: "old-cycle", historicalCycle: true, canRender: true, canManagePacks: false });
    await expect(readInventoryForms(manager, "other-vehicle", "old-cycle")).rejects.toThrow("unavailable");
    await expect(readInventoryForms(manager, "vehicle", "wrong-cycle")).rejects.toThrow("inventory cycle");
    const selected = INVENTORY_FORMS.find(form => form.id === "archive-checklist")!;
    const archived = parseFormsAction({ action: "render", ids: [selected.id], inputs: { [selected.id]: Object.fromEntries(selected.fields.map(field => [field.key, "Sample"])) } });
    if (!("forms" in archived)) throw new Error("Bad fixture");
    await expect(generateInventoryForms(manager, "vehicle", archived, "old-cycle")).resolves.toHaveProperty("bytes");
    const current = INVENTORY_FORMS.find(form => form.id === "intake-summary")!;
    expect(model.unavailable[current.id]).toContain("Closed cycles");
    const intake = parseFormsAction({ action: "render", ids: [current.id], inputs: { [current.id]: Object.fromEntries(current.fields.map(field => [field.key, "Sample"])) } });
    if (!("forms" in intake)) throw new Error("Bad fixture");
    await expect(generateInventoryForms(manager, "vehicle", intake, "old-cycle")).rejects.toThrow("Closed cycles");
    const change = parseFormsAction(pack);
    if ("forms" in change) throw new Error("Bad fixture");
    await expect(changeInventoryFormsPack(manager, "vehicle", change, "old-cycle")).rejects.toThrow("authorized manager");
  });
  it("denies a nonmanager and refuses stale pack edits without mutation", async () => {
    const parsed = parseFormsAction(pack);
    if ("forms" in parsed) throw new Error("Bad fixture");
    await expect(changeInventoryFormsPack({ ...manager, roles: ["Mechanic"] }, "vehicle", parsed)).rejects.toThrow("authorized manager");
    const update = parseFormsAction({ ...pack, action: "update-pack", updatedAt: "old" });
    if ("forms" in update) throw new Error("Bad fixture");
    db.documentLibraryPacketTemplate.findFirst.mockResolvedValue({ status: "ACTIVE", updatedAt: new Date("2026-01-01") });
    await expect(changeInventoryFormsPack(manager, "vehicle", update)).rejects.toThrow("Another staff");
    expect(db.documentLibraryPacketTemplate.update).not.toHaveBeenCalled();
    expect(db.documentLibraryAuditEvent.create).not.toHaveBeenCalled();
  });
});
