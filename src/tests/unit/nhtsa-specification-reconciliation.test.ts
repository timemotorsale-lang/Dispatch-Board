import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { EnterpriseCommandRepository } from "@/server/enterprise-command/repository";
import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { decodeVinWithNhtsa } from "@/server/vehicle-identification/nhtsa";
import { reconcileNhtsaSpecifications } from "@/server/vehicle-identification/nhtsa-specification-reconciliation";
import { createVehicleRegistryRepository, type VehicleRegistryRepository } from "@/server/vehicle-registry/repository";
import { reconcileRegistryVehicleSpecifications } from "@/server/vehicle-registry/service";

const vin = "1HGCM82633A004352";
const identity = { vin, year: 2003, make: "Honda", model: " accord ", vinState: "VALID", duplicateKey: null, mergedIntoVehicleId: null };
const staff = { source: "STAFF_OBSERVED", authority: "STAFF_OBSERVATION" };
const previous = { vin, provider: "STAFF_CONFIRMED", specifications: { trim: "EX-L", engineCylinders: null, abs: null, notes: "Keep staff notes", modelYear: 2003, make: "Honda", model: "Accord", seats: 0 }, fieldOrigins: { trim: staff, abs: staff, notes: staff } };
const manager: AuthenticatedUser = { id: "manager-1", name: "Manager", email: "manager@example.com", isActive: true, roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] } };
const vehicle = { ...identity, id: "vehicle-1", version: 2, updatedAt: new Date("2026-12-23T13:00:00Z"), specificationSnapshot: previous };
const body = { expectedVersion: 2, reason: "Reconcile source details", idempotencyKey: "spec-1" };
async function fixture() {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ Results: [{ VIN: vin, ErrorCode: "0", ModelYear: "2003", Make: "HONDA", Model: "ACCORD", Trim: "EX", EngineCylinders: "6", ABS: "Standard", Seats: "5", AdaptiveCruiseControl: "Optional" }] }), { status: 200 }));
  return decodeVinWithNhtsa(vin, { fetcher, now: () => new Date("2026-12-23T13:10:00Z") });
}

describe("NHTSA canonical specification reconciliation", () => {
  it("fills missing values only, protecting even deliberately blank staff values and unknown equipment", async () => {
    const result = reconcileNhtsaSpecifications(identity, previous, await fixture());
    expect(result.addedFields).toEqual(["engineCylinders", "adaptiveCruiseControl"]);
    expect(result.snapshot.specifications).toEqual({ ...previous.specifications, engineCylinders: "6", adaptiveCruiseControl: "Optional" });
    expect(result.snapshot.fieldOrigins).toMatchObject({ ...previous.fieldOrigins, engineCylinders: { source: "NHTSA_VPIC", sourceReference: vin, retrievedAt: "2026-12-23T13:10:00.000Z", mappingVersion: 3 } });
    expect(result.conflicts).toEqual(expect.arrayContaining([{ field: "trim", stored: "EX-L", decoded: "EX" }, { field: "abs", stored: null, decoded: "Standard" }, { field: "seats", stored: 0, decoded: "5" }]));
    expect(result.snapshot).toMatchObject({ provider: "STAFF_CONFIRMED", lastReconciliation: { provider: "NHTSA_VPIC", mappingVersion: 3, addedFields: result.addedFields } });
    expect(previous.specifications.engineCylinders).toBeNull();
  });

  it.each([{ vin: "5XYRGDLC9MG022398" }, { year: 2004 }, { make: "Toyota" }, { model: "Accord Sport" }, { vinState: "LEGACY_UNVERIFIED" }, { mergedIntoVehicleId: "other" }, { duplicateKey: "VIN" }])("rejects mismatching or noncanonical identity %j", async (changed) => {
    const decode = await fixture();
    expect(() => reconcileNhtsaSpecifications({ ...identity, ...changed }, previous, decode)).toThrow(EnterpriseCommandConflictError);
  });

  it("rejects a stored snapshot attributed to another vehicle", async () => {
    const decode = await fixture();
    expect(() => reconcileNhtsaSpecifications(identity, { ...previous, vin: "5XYRGDLC9MG022398" }, decode)).toThrow("stored specification identity conflicts");
    expect(() => reconcileNhtsaSpecifications(identity, { ...previous, specifications: { model: "Civic" } }, decode)).toThrow("stored specification identity conflicts");
  });

  it("rechecks missing values without rewriting previously reconciled origins on subsequent refreshes", async () => {
    const decode = await fixture();
    const first = reconcileNhtsaSpecifications(identity, null, decode);
    const later = reconcileNhtsaSpecifications(identity, first.snapshot, { ...decode, retrievedAt: "2026-12-23T14:10:00.000Z" });
    expect(later.addedCount).toBe(0);
    expect(later.conflictCount).toBe(0);
    expect(later.snapshot).toMatchObject({ fieldOrigins: first.snapshot.fieldOrigins, decodedAt: decode.retrievedAt, lastReconciliation: { retrievedAt: "2026-12-23T14:10:00.000Z" } });
  });

  it("uses a fresh canonical decode and rejects unauthorized/stale requests before reaching the provider", async () => {
    const getSpecificationVehicle = vi.fn().mockResolvedValue(vehicle), getSpecificationReconciliationReplay = vi.fn().mockResolvedValue(null), reconcileSpecifications = vi.fn().mockResolvedValue({ version: 3 });
    const decode = vi.fn().mockResolvedValue(await fixture());
    const input = { decode, organizationId: "org-1", enforceRollout: false, repository: { getSpecificationVehicle, getSpecificationReconciliationReplay, reconcileSpecifications } as unknown as VehicleRegistryRepository, foundationRepository: { listCapabilityGrants: vi.fn().mockResolvedValue([]), listFeatureFlags: vi.fn().mockResolvedValue([]) } as unknown as EnterpriseCommandRepository };
    await expect(reconcileRegistryVehicleSpecifications({ ...manager, roles: ["Parts Specialist"] }, vehicle.id, body, input)).rejects.toThrow("capability required");
    await expect(reconcileRegistryVehicleSpecifications(manager, vehicle.id, { ...body, expectedVersion: 1 }, input)).rejects.toThrow("vehicle changed");
    expect(decode).not.toHaveBeenCalled();
    await expect(reconcileRegistryVehicleSpecifications(manager, vehicle.id, { ...body, vin: "ignore-client-vin" }, input)).resolves.toMatchObject({ version: 3 });
    expect(decode).toHaveBeenCalledWith(vin, { modelYear: 2003, now: expect.any(Function) });
    expect(reconcileSpecifications).toHaveBeenCalledWith(expect.objectContaining({ subjectId: vehicle.id, organizationId: "org-1", expectedVersion: 2, commandType: "RECONCILE_NHTSA_SPECIFICATIONS" }), expect.objectContaining({ vin }));
    getSpecificationReconciliationReplay.mockResolvedValue({ duplicate: true, version: 3 });
    await expect(reconcileRegistryVehicleSpecifications(manager, vehicle.id, body, input)).resolves.toMatchObject({ duplicate: true });
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("writes only the snapshot/version, compares row timestamps, and audits the result atomically", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = { enterpriseAggregateVersion: { findUnique: vi.fn().mockResolvedValue({ id: "aggregate-1", version: 2 }), update: vi.fn() }, enterpriseCommandLedger: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: "cmd" }) }, enterpriseDomainEvent: { create: vi.fn().mockResolvedValue({ id: "event" }) }, enterpriseAuditEvent: { create: vi.fn() }, enterpriseOutboxMessage: { create: vi.fn() }, vehicle: { findFirst: vi.fn().mockResolvedValue(vehicle), updateMany } };
    const repository = createVehicleRegistryRepository({ $transaction: (callback: (value: typeof tx) => unknown) => callback(tx) } as never);
    const cmd = { ...body, actorUserId: manager.id, commandType: "RECONCILE_NHTSA_SPECIFICATIONS", correlationId: "correlation", domain: "VEHICLE_REGISTRY", locationId: null, organizationId: "org-1", payload: { provider: "NHTSA_VPIC" }, requestHash: "hash", subjectId: vehicle.id, subjectType: "VEHICLE" };
    const decode = await fixture();
    await expect(repository.reconcileSpecifications(cmd, decode)).resolves.toMatchObject({ result: { id: vehicle.id, addedCount: 2, conflictCount: 3 }, version: 3, duplicate: false });
    expect(updateMany).toHaveBeenCalledWith({ where: { id: vehicle.id, organizationId: "org-1", version: 2, updatedAt: vehicle.updatedAt }, data: { version: 3, specificationSnapshot: expect.objectContaining({ specifications: expect.objectContaining({ trim: "EX-L", engineCylinders: "6" }) }) } });
    expect(tx.enterpriseAuditEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ priorValue: previous, newValue: expect.objectContaining({ conflictCount: 3 }) }) }));
    vi.clearAllMocks();
    updateMany.mockResolvedValue({ count: 0 });
    await expect(repository.reconcileSpecifications(cmd, decode)).rejects.toThrow("changed during reconciliation");
    expect(tx.enterpriseAuditEvent.create).not.toHaveBeenCalled();
    expect(tx.enterpriseCommandLedger.create).not.toHaveBeenCalled();
  });
});
