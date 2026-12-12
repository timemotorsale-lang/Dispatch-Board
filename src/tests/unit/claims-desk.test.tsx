import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ClaimsDesk } from "@/features/inventory/claims-desk";
import type { AuthenticatedUser } from "@/server/auth/store";
import { createInMemoryClaimsWorkspaceRepository, createInsuranceClaim, getClaimsDeskReadModel } from "@/server/claims-workspace/service";

const actor: AuthenticatedUser = {
  id: "advisor-test", name: "Test advisor", email: "advisor@example.test", isActive: true,
  roles: ["Service Advisor"], duties: { all: [], direct: [], roleDefaults: [] },
};

describe("claims desk", () => {
  it("opens on the staff work list without dashboards or preview cards", () => {
    const html = renderToStaticMarkup(<ClaimsDesk />);
    expect(html).toContain(">Claim Desk</h1>");
    expect(html).toContain("Find claims");
    expect(html).toContain("Start claim");
    expect(html).toContain('aria-label="Search existing claims"');
    expect(html).toContain("Needs action");
    for (const old of ["Next-action engine", "Command search", "Status intelligence", "Workflow guardrails", "Execution templates", "Claim Desk Workbench"]) {
      expect(html).not.toContain(old);
    }
    expect(html).not.toContain("Deqo Roble");
  });

  it("keeps core intake and optional fields available without adding a document dashboard", () => {
    const html = renderToStaticMarkup(<ClaimsDesk initialTool="start" />);
    for (const field of ["customerName", "vehicleVin", "claimNumber", "adjusterName", "adjusterEmail", "adjusterPhone"]) {
      expect(html).toContain(`name="${field}"`);
    }
    expect(html).toContain("<summary>Customer address</summary>");
    expect(html).toContain("<summary>Vehicle details</summary>");
    expect(html).toContain("<summary>Policy, adjuster, and loss location</summary>");
    expect(html).toContain("Lienholder · External follow-up");
    expect(html).not.toContain('name="followUpDate"');
  });

  it("opens verified after-sale intake with its linked customer and VIN", () => {
    const html = renderToStaticMarkup(<ClaimsDesk returningCustomer={{
      customerId: "customer-a", customerName: "Verified customer", returnTo: "/crm-next/customers/customer-a",
      vehicle: { id: "vehicle-a", vin: "TESTVIN-A", year: 2019, make: "Ford", model: "Fusion" },
    }} />);
    expect(html).toContain("Back to after-sale support");
    expect(html).toContain('value="Verified customer"');
    expect(html).toContain('value="TESTVIN-A"');
    expect(html).not.toContain('aria-label="Search existing claims"');
  });

  it("links to each claim's actual next tool and keeps external follow-up separate", async () => {
    const repository = createInMemoryClaimsWorkspaceRepository([]);
    const create = (input: Parameters<typeof createInsuranceClaim>[1]) => createInsuranceClaim(actor, input, { repository });
    const named = await create({ customerName: "Needs signed repair", vehicleVin: "TESTVIN-A", vehiclePlate: "SYN-PLATE", claimNumber: "SYN-A" });
    const draft = await create({ customerName: "Needs claim number", vehicleVin: "TESTVIN-B" });
    const ext = await create({ externalRole: "LIENHOLDER", followUpAccess: "NOT_AVAILABLE", followUpDate: "2026-12-31", followUpAction: "Ask carrier", vehicleStockNumber: "STK-EXTERNAL" });
    const model = await getClaimsDeskReadModel(actor, { repository });
    const html = renderToStaticMarkup(<ClaimsDesk model={model} />);
    const namedId = named.readModel.claim.id;
    const draftId = draft.readModel.claim.id;
    const extId = ext.readModel.claim.id;
    expect(html).toContain(`href="/vehicles/claims-workspace?claimId=${namedId}&amp;tool=repair-authorization"`);
    expect(html).toContain(`href="/vehicles/claims-workspace?claimId=${draftId}&amp;tool=carrier"`);
    expect(html).toContain(`href="/vehicles/claims-workspace?claimId=${extId}">Open follow-up`);
    expect(html).toContain("Needs action (3)");
    expect(model.claims.find(claim => claim.claim === "SYN-A")?.searchReferences).toContain("SYN-PLATE");
  });
});
