import { describe, expect, it } from "vitest";
import { CRM_DEALERSHIP_WORK_CATEGORIES, activeAccountLabels, customerCategoryDestination, customerReturnHref, normalizeCrmWorkCategoryId } from "@/features/crm-next/customer-work-categories";

describe("customer work routes", () => {
  it("keeps existing categories and adds the dealership paths to the shared list", () => {
    expect(CRM_DEALERSHIP_WORK_CATEGORIES.map(item => item.id)).toEqual(expect.arrayContaining([
      "retail-sale", "lease-to-own", "bhph", "daily-rental", "vehicle-loaner", "service-repair", "warranty", "claim",
      "ownership-support", "vehicle-delivery", "title-registration", "general-work",
    ]));
    expect(normalizeCrmWorkCategoryId("other")).toBeNull();
  });
  it("carries the exact customer to the selected existing deal workflow only when allowed", () => {
    for (const category of ["lease-to-own", "bhph", "daily-rental", "vehicle-loaner"] as const) {
      expect(customerCategoryDestination(category, "customer/a", false)).toBeNull();
      const url = new URL(customerCategoryDestination(category, "customer/a", true)!, "https://example.test");
      expect(url.pathname).toBe("/crm-next/deals/start");
      expect(Object.fromEntries(url.searchParams)).toEqual({ customerId: "customer/a", pathway: category, fromCustomer: "1" });
    }
  });
  it("starts separate after-sale intake and never routes an existing sold record into a new deal", () => {
    for (const [kind, route] of [["repair", "/vehicles/repair-orders"], ["warranty", "/crm-next/actions/new-case"], ["claim", "/vehicles/claims-desk"]] as const) {
      const url = new URL(customerReturnHref(kind, "customer/a", "vehicle/b"), "https://example.test");
      expect(url.pathname).toBe(route);
      expect(url.searchParams.get("customerId")).toBe("customer/a");
      expect(url.searchParams.get("vehicleId")).toBe("vehicle/b");
      expect(url.searchParams.has("draftId")).toBe(false);
    }
    expect(activeAccountLabels.BHPH).toBe("Active BHPH account");
  });
});
