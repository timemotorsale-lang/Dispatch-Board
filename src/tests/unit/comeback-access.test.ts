import { describe, expect, it } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import type { VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
import { canReadComebackFields, redactComebackCost, redactComebackIdentity } from "@/server/shop-completion/comeback-access";

const actor = { id: "advisor", isActive: true, roles: [], duties: { all: [] } } as unknown as AuthenticatedUser;
const now = new Date("2026-12-27T18:00:00Z");
const grant = (capability: string, constraints: unknown = {}, effect: "ALLOW" | "DENY" = "ALLOW"): VehicleCapabilityGrantRecord => ({ capability, constraints, effect, locationId: "store-a", validFrom: new Date("2026-01-01"), validTo: null });

describe("comeback access projection", () => {
  it("fails closed for field-constrained scope including constrained denies, and excludes other stores", () => {
    expect(canReadComebackFields(actor,[grant("REPAIR_ORDER_VIEW")],"REPAIR_ORDER_VIEW","store-a",now)).toBe(true);
    expect(canReadComebackFields(actor,[grant("REPAIR_ORDER_VIEW",{fieldAllowlist:["id"]})],"REPAIR_ORDER_VIEW","store-a",now)).toBe(false);
    expect(canReadComebackFields(actor,[grant("REPAIR_ORDER_VIEW"),grant("REPAIR_ORDER_VIEW",{ownResourcesOnly:true},"DENY")],"REPAIR_ORDER_VIEW","store-a",now)).toBe(false);
    expect(canReadComebackFields(actor,[grant("REPAIR_ORDER_VIEW")],"REPAIR_ORDER_VIEW","store-b",now)).toBe(false);
    expect(canReadComebackFields(actor,[grant("SERVICE_BILLING_VIEW",{maxAmountCents:100})],"SERVICE_BILLING_VIEW","store-a",now)).toBe(false);
  });

  it("redacts VIN/color and actual/estimated costs separately with no fallback", () => {
    const order={locationId:"store-a",vehicle:{vin:"VIN-ONLY",color:"Black",make:"Toyota"}};
    const record={originalRepairOrder:order,estimatedCostCents:5000,actualCostCents:1200};
    expect(redactComebackIdentity(order,[])).toEqual({locationId:"store-a",identityVisible:false,vehicle:{vin:null,color:null,make:"Toyota"}});
    expect(redactComebackIdentity(order,["store-a"])).toEqual({...order,identityVisible:true});
    expect(redactComebackCost(record,[])).toMatchObject({costVisible:false,estimatedCostCents:null,actualCostCents:null});
    expect(redactComebackCost(record,["store-a"])).toMatchObject({costVisible:true,estimatedCostCents:5000,actualCostCents:1200});
  });
});
