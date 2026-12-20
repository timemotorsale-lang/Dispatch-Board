import { describe, expect, it } from "vitest";
import { evaluateRetailMatch, type RetailIdentity, type ImportedIdentity } from "@/features/collections/domain/retail-onboarding";

const retail: RetailIdentity = { customerId: "c-1", customerName: "Alex Testerson", vehicleId: "v-1", vin: "JH4KA7660MC000001", stockNumber: "TEST-1" };
const imported: ImportedIdentity = { customerId: null, vehicleId: null, buyerNameRaw: "Testerson, Alex", vin: null, stockNumberRaw: "TEST1", lastImportRunId: "run1", missingFromImportAt: null, archivedAt: null, closedStatus: null };

describe("Retail onboarding evidence", () => {
  it("requires corroboration of buyer and vehicle, not a name or deal number alone", () => {
    expect(evaluateRetailMatch(retail, imported)).toMatchObject({ eligible: true, evidence: "Buyer name + Stock number" });
    expect(evaluateRetailMatch(retail, { ...imported, stockNumberRaw: null }).eligible).toBe(false);
    expect(evaluateRetailMatch(retail, { ...imported, buyerNameRaw: "Another person" }).eligible).toBe(false);
    expect(evaluateRetailMatch(retail, { ...imported, vin: retail.vin, stockNumberRaw: null }).eligible).toBe(true);
  });
  it("never overrides another customer, vehicle, VIN or stock identity", () => {
    for (const conflict of [{ customerId: "other" }, { vehicleId: "other" }, { vin: "JH4KA7660MC000002" }, { stockNumberRaw: "OTHER" }]) {
      expect(evaluateRetailMatch(retail, { ...imported, ...conflict }).eligible).toBe(false);
    }
  });
  it("does not link unimported, absent or closed accounts", () => {
    for (const unavailable of [{ lastImportRunId: null }, { missingFromImportAt: new Date() }, { archivedAt: new Date() }, { closedStatus: "CLOSED" }]) {
      expect(evaluateRetailMatch(retail, { ...imported, ...unavailable }).eligible).toBe(false);
    }
  });
});
