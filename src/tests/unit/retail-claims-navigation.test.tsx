import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { matchesRetailTool } from "@/features/retail-dms/routes";
import { retailClaimsTool } from "@/server/retail-dms/claims-navigation";
import { RetailToolDirectory } from "@/features/retail-dms/retail-home";
import { getClaimsDeskReadModel, createInMemoryClaimsWorkspaceRepository } from "@/server/claims-workspace/service";
import { ClaimsDesk } from "@/features/inventory/claims-desk";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  access: vi.fn(),
}));
vi.mock("@/server/auth/current-user", () => ({ requireCurrentUser: mocks.user }));
vi.mock("@/server/retail-dms/access", () => ({ getRetailDmsAccess: mocks.access }));
vi.mock("@/server/crm-next/access", () => ({ resolveCrmNextAccess: () => ({ allowed: false }) }));
vi.mock("@/server/crm-next/pipeline-service", () => ({ pipelineAccess: vi.fn() }));
vi.mock("@/server/document-library/permission-policy", () => ({ canOpenDocumentLibrary: () => false }));
vi.mock("@/server/enterprise-command/repository", () => ({ createEnterpriseCommandRepository: () => ({ listCapabilityGrants: async () => null }) }));
vi.mock("@/server/enterprise-command/vehicle-capabilities", () => ({ evaluateVehicleCapability: () => ({ allowed: false }) }));
vi.mock("@/server/policies/access", () => ({ canCreateAppointment: () => false, canUseOwnDeals: () => false, canViewFullBoard: () => false }));
vi.mock("@/server/retail-dms/home", () => ({ readRetailHome: async () => ({ date: "2027-01-01", store: false, canSeeStore: false, incomplete: false, rows: [], calendar: null }), searchRetailHome: vi.fn() }));
vi.mock("@/server/inventory-unit/inventory-add-access", () => ({ allowedInventoryAddLocations: async () => [] }));
vi.mock("@/features/retail-dms/products-workspace", () => ({ ProductsWorkspace: () => null }));

const actor: AuthenticatedUser = {
  id: "retail-claims-test", name: "Test manager", email: "test@example.test", isActive: true,
  roles: ["General Manager"], duties: { all: [], direct: [], roleDefaults: [] },
};
const org = INITIAL_ORGANIZATION.id;

describe("Retail DMS insurance claims entry", () => {
  it("renders a direct link to the existing Claims Desk, with searchable operational aliases", () => {
    const tool = retailClaimsTool(actor, org);
    expect(tool).not.toBeNull();
    for (const query of ["claim", "INSURANCE", "claims desk", "accident", "adjuster", "collision repair", "repair insurance", "  carrier  "]) {
      expect(matchesRetailTool(tool!, query)).toBe(true);
    }
    expect(matchesRetailTool(tool!, "financing")).toBe(false);
    const html = renderToStaticMarkup(<RetailToolDirectory tools={[tool!, { title: "Financing", href: "/retail?area=financing" }]} />);
    expect(html).toContain("All tools");
    expect(html).toContain('href="/vehicles/claims-desk"');
    expect(html).toContain("Insurance claims");
    expect(html).toContain("Financing");
  });

  it("hides the entry from denied roles, inactive users, and a different organization", async () => {
    const salesperson = { ...actor, roles: ["Salesperson"] };
    for (const user of [salesperson, { ...actor, isActive: false }]) {
      expect(retailClaimsTool(user, org)).toBeNull();
      await expect(getClaimsDeskReadModel(user, { repository: createInMemoryClaimsWorkspaceRepository([]) })).rejects.toThrow("not authorized");
    }
    expect(retailClaimsTool(actor, "another-org")).toBeNull();
    const html = renderToStaticMarkup(<RetailToolDirectory tools={[{ title: "Customers", href: "/crm-next/customers" }]} />);
    expect(html).not.toContain("/vehicles/claims-desk");
  });

  it("keeps authorized staff on the canonical find/start workflow without creating a claim", async () => {
    const advisor = { ...actor, roles: ["Service Advisor"] };
    expect(retailClaimsTool(advisor, org)?.href).toBe("/vehicles/claims-desk");
    const repository = createInMemoryClaimsWorkspaceRepository([]);
    const model = await getClaimsDeskReadModel(advisor, { repository });
    expect(model.claims).toEqual([]);
    const html = renderToStaticMarkup(<ClaimsDesk model={model} />);
    expect(html).toContain("Find claims");
    expect(html).toContain("Start claim");
    expect((await getClaimsDeskReadModel(advisor, { repository })).claims).toEqual([]);
  });

  it("also wires the permission-aware link into the actual Retail DMS page", async () => {
    const { default: RetailDmsPage } = await import("@/app/(app)/retail/page");
    mocks.access.mockResolvedValue({ organizationId: org, locationId: "store-a", userId: actor.id });
    mocks.user.mockResolvedValue(actor);
    const allowed = renderToStaticMarkup(await RetailDmsPage({}));
    expect(allowed).toContain('href="/vehicles/claims-desk"');
    expect(allowed).toContain("Insurance claims");
    mocks.user.mockResolvedValue({ ...actor, roles: ["Inventory Manager"] });
    const denied = renderToStaticMarkup(await RetailDmsPage({}));
    expect(denied).not.toContain("/vehicles/claims-desk");
    mocks.user.mockResolvedValue(actor);
    mocks.access.mockResolvedValue({ organizationId: "different-org", locationId: "store-b", userId: actor.id });
    const otherOrg = renderToStaticMarkup(await RetailDmsPage({}));
    expect(otherOrg).not.toContain("/vehicles/claims-desk");
  });

  it("keeps ordinary title search working with multiple words", () => {
    const tool = { title: "Products & accessories", href: "/retail?area=products" };
    expect(matchesRetailTool(tool, "accessories products")).toBe(true);
    expect(matchesRetailTool(tool, "")).toBe(true);
    expect(matchesRetailTool(tool, "claim")).toBe(false);
  });
});
