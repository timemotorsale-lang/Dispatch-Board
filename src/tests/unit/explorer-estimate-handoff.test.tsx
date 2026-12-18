import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "@/tests/helpers/render-with-app-router";
import { isExplorerPartsAllowance, explorerEstimateIssues, explorerEstimateSeed, unresolvedExplorerAllowance, prepareExplorerQuote } from "@/lib/explorer-estimate-handoff";
import { EstimateHandoffReview } from "@/features/diagnostics/labor-guide-entry";
import { EstimateWorkflowNextStep } from "@/features/inventory/estimate-workflow-next-step";
import { LABOR_OPERATION_TAXONOMY } from "@/server/diagnostics/labor-operation-taxonomy";
import { normalizeEstimate } from "@/server/shop-planning/domain";
import { EnterpriseLaborGuideConsole } from "@/features/diagnostics/enterprise-labor-guide-console";
import { ServiceDocument } from "@/features/inventory/service-document";
import type { ServiceDocumentContent } from "@/server/repair-order/service-documents";

const catalog = LABOR_OPERATION_TAXONOMY.flatMap(system => system.groups.flatMap(group => group.operations));
const raw = (lines: unknown[], rate = 150) => JSON.stringify({ version: 1, rate, lines });
const selected = { id: "front-pads-rotors", label: "Replace front pads & rotors", hours: 2.1, parts: 120 };

describe("Explorer to official estimate handoff", () => {
  it("preserves linked preliminary quote details through the visual review handoff", () => {
    const details = { customer: "Synthetic Customer", customerId: "customer-1", vehicle: "2017 Acura TLX", vehicleId: "vehicle-1", vin: "19UUB2F50HA012345", concern: "Brake noise" };
    const result = prepareExplorerQuote(JSON.stringify({ version: 1, rate: 150, lines: [selected], quoteDetails: details }), catalog, ["brakes"], () => "11111111-2222-4333-8444-555555555555");
    expect(result.seed.details).toEqual(details);
    const html = renderToStaticMarkup(<EnterpriseLaborGuideConsole activeRepairOrder={null} catalog={[]} laborAddOns={[]} repairTaxonomy={LABOR_OPERATION_TAXONOMY} initialExplorerSeed={result.seed} />);
    expect(html).toContain("Synthetic Customer");
    expect(html).toContain("2017 Acura TLX");
  });
  it("opens held work as an editable quote without a labor-basis questionnaire", () => {
    const held = { id: "door-glass", label: "Replace door glass", hours: 2, parts: 90 };
    const draft = raw([held]);
    expect(() => explorerEstimateSeed(draft, catalog, ["brakes"])).toThrow("connected catalog audit");
    const result = prepareExplorerQuote(draft, catalog, ["brakes"], () => "11111111-2222-4333-8444-555555555555");
    expect(result.seed.labor[0]).toMatchObject({ title: "Replace door glass", hours: 2, system: "Staff-reviewed custom work" });
    expect(result.seed.parts[0].unitPrice).toBe(90);
    expect(result.seed.reviewNote).toContain("door-glass");
    expect(result.seed.reviewNote).not.toContain("reviewed");
    expect(result.seed.parts[0]).toMatchObject({ name: "Parts for Replace door glass", pricingStatus: "ESTIMATED" });
    expect(() => explorerEstimateSeed(draft, catalog, ["brakes"])).toThrow();
    expect(() => prepareExplorerQuote(raw([{ ...held, hours: null }]), catalog, [], () => "unused")).toThrow("missing hours");
    expect(prepareExplorerQuote(raw([{ ...held, parts: null }]), catalog, [], () => "11111111-2222-4333-8444-555555555555").seed.parts[0].pricingStatus).toBe("PRICE_PENDING");
  });
  it("identifies blocked operations without converting them to custom work or dropping selections", () => {
    const draft = raw([selected, { ...selected, id: "unknown", label: "Unapproved repair" }]);
    expect(explorerEstimateIssues(draft, catalog, ["brakes"])).toEqual([{ id: "unknown", label: "Unapproved repair", message: expect.stringContaining("connected catalog audit") }]);
    expect(() => explorerEstimateSeed(draft, catalog, ["brakes"])).toThrow("connected catalog audit");
    expect(JSON.parse(draft).lines).toHaveLength(2);
    const html = renderToStaticMarkup(<EstimateHandoffReview error="Catalog review required" issues={explorerEstimateIssues(draft, catalog, ["brakes"])} repairOrder={{ id: "ro/1", repairOrderNumber: "RO-1" }} />);
    expect(html).toContain("Unapproved repair");
    expect(html).toContain("Return to saved work");
    expect(html).not.toContain("Open existing guide for staff review");
  });
  it("keeps saved estimate printing and next-step review scoped to the same RO", () => {
    const html = renderToStaticMarkup(<EstimateWorkflowNextStep repairOrderId="ro/1" estimateId="est/2" />);
    expect(html).toContain("Estimate saved to this RO");
    expect(html).toContain("repairOrderId=ro%2F1&amp;estimateId=est%2F2");
    expect(html).toContain("does not authorize repairs");
  });
  it("preserves hours and allowances without converting the sample vehicle, rate or approval into live facts", () => {
    const { draft, seed } = explorerEstimateSeed(raw([selected]), catalog, ["brakes", "steering"]);
    expect(draft.rate).toBe(150);
    expect(seed.labor[0]).toMatchObject({ id: "front-brake-pads-rotors", rowId: "front-brake-pads-rotors", hours: 2.1 });
    expect(seed.parts[0]).toMatchObject({ unitPrice: 120, pricingStatus: "PRICE_PENDING", number: "", laborRowId: "front-brake-pads-rotors" });
    expect(unresolvedExplorerAllowance(seed.parts[0])).toBe(true);
    const editedAllowance = { ...seed.parts[0], id: "part-explorer-quote-2", name: "Renamed brake parts allowance" };
    expect(isExplorerPartsAllowance(editedAllowance)).toBe(true);
    expect(isExplorerPartsAllowance({ id: "part-explorer-item-2" })).toBe(false);
    expect(unresolvedExplorerAllowance({ ...seed.parts[0], name: "Actual pad set", number: "PART-1" })).toBe(false);
    expect(seed).not.toHaveProperty("vehicle");
    expect(seed).not.toHaveProperty("authorization");
    const html = renderToStaticMarkup(<EnterpriseLaborGuideConsole activeRepairOrder={null} catalog={[]} laborAddOns={[]} repairTaxonomy={LABOR_OPERATION_TAXONOMY} initialExplorerSeed={seed} />);
    expect(html).toContain("Replace the provisional allowance with itemized parts.");
    expect(html).toContain("Replace front brake pads and rotors");
    expect(html).not.toContain("2019 Ford F-150");
  });
  it("refuses invalid, unknown, unpriced and held catalog work without silently dropping lines", () => {
    expect(() => explorerEstimateSeed(raw([]), catalog, ["brakes"])).toThrow("missing or invalid");
    expect(() => explorerEstimateSeed(raw([{ ...selected, hours: null }]), catalog, ["brakes"])).toThrow("Enter labor hours");
    expect(() => explorerEstimateSeed(raw([{ ...selected, id: "unknown" }]), catalog, ["brakes"])).toThrow("connected catalog audit");
    expect(() => explorerEstimateSeed(raw([selected]), catalog, [])).toThrow("connected catalog audit");
    expect(() => explorerEstimateSeed(raw([{ ...selected, id: "front-brake-pads-rotors" }, selected]), catalog, ["brakes"])).toThrow();
  });
  it("preserves genuine custom work and keeps unpriced parts pending", () => {
    const custom = { ...selected, id: "custom-11111111-2222-4333-8444-555555555555", laborBasis: "MANUAL", parts: null };
    const { seed } = explorerEstimateSeed(raw([custom]), catalog, []);
    expect(seed.labor[0]).toMatchObject({ title: selected.label, system: "Staff-reviewed custom work", hours: 2.1 });
    expect(seed.parts[0]).toMatchObject({ pricingStatus: "PRICE_PENDING", unitPrice: 0 });
    expect(() => explorerEstimateSeed(raw([{ ...custom, laborBasis: "PLANNING" }]), catalog, [])).toThrow();
    expect(explorerEstimateSeed(raw([{ ...custom, parts: 0 }]), catalog, []).seed.parts).toEqual([]);
  });
  it("rejects placeholder parts on the server even if a client marks their price reviewed", () => {
    const now = new Date("2026-10-18T12:00:00Z");
    const request = { presentedAt: now.toISOString(), expiresAt: "2026-10-25T12:00:00Z", lineItems: [{ key: "part-explorer-allowance-0", type: "PART", description: "Unitemized allowance: brakes", partNumber: "", quantity: 1, unitPriceCents: 12000 }], idempotencyKey: "synthetic", reason: "Synthetic review", presentationChannel: "INTERNAL", taxBoundary: "Synthetic policy" };
    expect(() => normalizeEstimate(request, now)).toThrow("Replace unitemized");
    expect(() => normalizeEstimate({ ...request, lineItems: [{ ...request.lineItems[0], description: "Actual pad set", partNumber: "P-123" }] }, now)).not.toThrow();
  });
});

describe("issued document continuation", () => {
  const content = { title: "Official estimate", number: "EST-1", issuedAt: "2026-10-18T12:00:00Z", identity: { timezone: "America/Chicago" }, lines: [], notes: [] } as unknown as ServiceDocumentContent;
  it("offers staff printing, authorization and guarded invoicing for the same RO", () => {
    const html = renderToStaticMarkup(<ServiceDocument content={content} sha256="proof" templateVersion="v1" repairOrderId="ro/1" />);
    expect(html).toContain(">Print</button>");
    expect(html).toContain('alt="Time Motor Sales"');
    expect(html).toContain("View Documents &amp; Approvals");
    expect(html).toContain("/vehicles/shop-planning?repairOrderId=ro%2F1");
    expect(html).toContain("/vehicles/service-billing?repairOrderId=ro%2F1");
  });
  it("does not expose staff continuation links on customer portal documents", () => {
    const html = renderToStaticMarkup(<ServiceDocument content={content} sha256="proof" templateVersion="v1" />);
    expect(html).not.toContain("/vehicles/");
    expect(html).not.toContain("View Documents");
  });
});

it("links a saved estimate directly to its provided authorization context", () => {
  const next = "/vehicles/repair-workbench?repairOrderId=ro-1&step=authorization&workflow=rapid#repair-workflow-action";
  const html = renderToStaticMarkup(<EstimateWorkflowNextStep repairOrderId="ro-1" estimateId="est-2" nextHref={next} />);
  expect(html).toContain("Continue to authorization");
  expect(html).toContain("step=authorization&amp;workflow=rapid#repair-workflow-action");
  expect(html).toContain("estimateId=est-2");
});
