import { describe, expect, it } from "vitest";
import { exactOverviewIdentity } from "@/server/tms-recon/ro-overview-access";
import type { getShopPlanningDetail } from "@/server/shop-planning/service";
type Order = Awaited<ReturnType<typeof getShopPlanningDetail>>;
const order = {
  organizationId: "org", vehicleId: "vehicle", locationId: "store", origin: "CUSTOMER_REPAIR", customerId: "customer",
  vehicle: { id: "vehicle", organizationId: "org" },
  customer: { id: "customer", organizationId: "org" },
  serviceVisit: { organizationId: "org", locationId: "store", vehicleId: "vehicle", customerId: "customer", origin: "CUSTOMER_REPAIR" },
} as Order;
describe("RO Overview exact identity", () => {
  it("accepts a matching customer and vehicle", () => expect(exactOverviewIdentity(order)).toBe(true));
  it("rejects a mismatched customer organization, location or vehicle", () => {
    expect(exactOverviewIdentity({...order, customer: {...order.customer!, organizationId: "other"}})).toBe(false);
    expect(exactOverviewIdentity({...order, serviceVisit: {...order.serviceVisit, locationId: "other"}})).toBe(false);
    expect(exactOverviewIdentity({...order, serviceVisit: {...order.serviceVisit, vehicleId: "other"}})).toBe(false);
    expect(exactOverviewIdentity({...order, vehicle: {...order.vehicle, organizationId: "other"}})).toBe(false);
  });
});
