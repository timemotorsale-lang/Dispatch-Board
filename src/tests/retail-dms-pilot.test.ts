import { describe, expect, it } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { resolveRetailDmsPilotScope, resolveRetailSharedCashParticipants } from "@/server/retail-dms/pilot-policy";

const staff = (id: string, roles: string[], isActive = true): AuthenticatedUser => ({
  id, isActive, roles, name: id, email: id + "@example.test",
  duties: { direct: [], roleDefaults: [], all: [] }
});
const env = {
  RETAIL_DMS_PILOT: "on",
  RETAIL_DMS_ORGANIZATION_ID: "pilot-org",
  RETAIL_DMS_LOCATION_ID: "pilot-store",
  RETAIL_DMS_USER_IDS: "manager, coordinator"
};

describe("Retail DMS pilot account and scope", () => {
  it("admits exact configured manager and coordinator accounts", () => {
    expect(resolveRetailDmsPilotScope(staff("manager", ["General Manager"]), "pilot-org", env))
      .toEqual({ organizationId: "pilot-org", locationId: "pilot-store", userId: "manager" });
    expect(resolveRetailDmsPilotScope(staff("coordinator", ["Operations Coordinator"]), "pilot-org", env))
      .toMatchObject({ userId: "coordinator" });
  });

  it("defaults off, never grants by role alone, and denies inactive and mechanic-only accounts", () => {
    expect(resolveRetailDmsPilotScope(staff("manager", ["General Manager"]), "pilot-org", {})).toBeNull();
    expect(resolveRetailDmsPilotScope(staff("other", ["General Manager"]), "pilot-org", env)).toBeNull();
    expect(resolveRetailDmsPilotScope(staff("manager", ["Mechanic"]), "pilot-org", env)).toBeNull();
    expect(resolveRetailDmsPilotScope(staff("manager", ["General Manager"], false), "pilot-org", env)).toBeNull();
    expect(resolveRetailDmsPilotScope(null, "pilot-org", env)).toBeNull();
  });

  it("admits the named Inventory Manager without admitting other inventory staff", () => {
    const three = { ...env, RETAIL_DMS_USER_IDS: "manager,coordinator,inventory" };
    expect(resolveRetailDmsPilotScope(staff("inventory", ["Inventory Manager"]), "pilot-org", three))
      .toMatchObject({ userId: "inventory" });
    expect(resolveRetailDmsPilotScope(staff("other", ["Inventory Manager"]), "pilot-org", three)).toBeNull();
  });

  it("requires a separate two-person cash edit pair when three users have pilot access", () => {
    const three = { ...env, RETAIL_DMS_USER_IDS: "manager,coordinator,inventory" };
    expect(resolveRetailSharedCashParticipants(env)).toEqual(["manager", "coordinator"]);
    expect(resolveRetailSharedCashParticipants(three)).toBeNull();
    expect(resolveRetailSharedCashParticipants({ ...three, RETAIL_DMS_SHARED_CASH_USER_IDS: "manager,coordinator" }))
      .toEqual(["manager", "coordinator"]);
    for (const ids of ["manager,other", "manager,manager", "manager,coordinator,inventory", ""]) {
      expect(resolveRetailSharedCashParticipants({ ...three, RETAIL_DMS_SHARED_CASH_USER_IDS: ids })).toBeNull();
    }
  });

  it("rejects a different organization, a missing store, wildcard, duplicate and oversized lists", () => {
    const manager = staff("manager", ["General Manager"]);
    expect(resolveRetailDmsPilotScope(manager, "other-org", env)).toBeNull();
    expect(resolveRetailDmsPilotScope(manager, "pilot-org", { ...env, RETAIL_DMS_LOCATION_ID: "" })).toBeNull();
    for (const ids of ["*", "manager,*", "manager,", "manager,manager", "manager,coordinator,inventory,extra"]) {
      expect(resolveRetailDmsPilotScope(manager, "pilot-org", { ...env, RETAIL_DMS_USER_IDS: ids })).toBeNull();
    }
  });
});
