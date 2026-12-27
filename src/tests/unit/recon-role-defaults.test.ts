import { describe, expect, it } from "vitest";
import { defaultReconRoleQuery } from "@/features/tms-recon/role-defaults";
describe("Recon role-specific navigation defaults",()=>{
  it("keeps management on full authorized prioritized work",()=>expect(defaultReconRoleQuery(["General Manager","Mechanic"])).toEqual({}));
  it("prioritizes vehicle operations over mechanic support",()=>expect(defaultReconRoleQuery(["Mechanic","Vehicle Operations Lead"])).toEqual({vehicleType:"INVENTORY_RECON"}));
  it("opens mechanic personal queue",()=>expect(defaultReconRoleQuery(["Mechanic"])).toEqual({mine:true}));
  it("prioritizes customer check-in for front desk",()=>expect(defaultReconRoleQuery(["Operations Coordinator"])).toEqual({vehicleType:"CUSTOMER_REPAIR",column:"CHECK_IN"}));
  it("prioritizes inventory detail for marketing",()=>expect(defaultReconRoleQuery(["Marketing/Advertisement Manager"])).toEqual({vehicleType:"INVENTORY_RECON",column:"DETAIL"}));
  it("does not manufacture permissions for unknown role",()=>expect(defaultReconRoleQuery(["Other"])).toEqual({}));
});
