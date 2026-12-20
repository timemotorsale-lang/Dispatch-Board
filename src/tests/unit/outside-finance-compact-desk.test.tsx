import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const fixture = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@/features/crm-next/deal-draft-workspace", async importOriginal => {
  const actual = await importOriginal<typeof import("@/features/crm-next/deal-draft-workspace")>();
  return { ...actual, useDealDraftState: (name: string, initial: unknown) => [fixture.state[name] ?? (typeof initial === "function" ? initial() : initial), vi.fn()] };
});
vi.mock("@/features/crm-next/vehicle-sale-form-library", () => ({
  VehicleSaleFormLibrary: ({ salePrice, loan }: { salePrice: string; loan: Record<string, string> }) => <button data-deal-packet-open data-sale-price={salePrice} data-down-payment={loan.downPayment}>Open sale forms library</button>
}));

import { EMPTY_OUTSIDE_FINANCE_WORKSHEET } from "@/lib/outside-finance-worksheet";
import { OutsideFinanceExecutionDesk } from "@/features/crm-next/crm-next-deal-start-tool";

const prefill = { address: "", dateOfBirth: "", email: "", idLast4: "", idState: "", idType: "", phoneNumber: "", ssnLast4: "" };
const terms = { salePrice: "$15,000.00", downPayment: "$2,000.00", tradePayoff: "$500.00", amountDueAtDelivery: "$100.00", expectedFundingDate: "2026-12-21" };
const funding = { fundingPath: "Outside finance", lenderName: "Demo bank", approvalNumber: "TEST-123", onePayReference: "", lienholderAddress: "", stipulations: "" };

function renderDesk(documentsMode = false, saveBusy = false) {
  return renderToStaticMarkup(<OutsideFinanceExecutionDesk amount="$13,500.00" customerPrefill={prefill} customerName="Demo buyer" documentsMode={documentsMode} saveBusy={saveBusy} onAmountChange={vi.fn()} onSaveDraft={vi.fn()} onComplete={vi.fn()} onContinueDocuments={vi.fn()} onVehicleChange={vi.fn()} statusKind="idle" vehicle="DEMO-001" />);
}

beforeEach(() => { fixture.state = { terms, funding, outsideWorksheet: { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET, active: "false" } }; });

describe("compact outside finance desk", () => {
  it("renders one stock field, a controlled VIN, and compact decoder in the outside vehicle section", () => {
    const html = renderDesk();
    const vehicleSection = html.match(/<details[^>]*id="outside-vehicle"[\s\S]*?<\/details>/)?.[0] ?? "";
    expect(vehicleSection).not.toContain("Vehicle / stock #");
    expect(vehicleSection.match(/<span>Stock no\.<\/span>/g)).toHaveLength(1);
    expect(vehicleSection).toContain('placeholder="17-character VIN"');
    expect(vehicleSection).toContain('value="DEMO-001"');
    expect(vehicleSection).toContain("Enter a VIN, then press Tab to decode.");
    expect(vehicleSection).not.toContain("Model year hint");
  });
  it("keeps pricing, the original calculation, and the document values with optional sections collapsed", () => {
    const html = renderDesk();
    expect(html).toContain('value="$13,500.00"');
    expect(html).toContain('value="$100.00"');
    expect(html).toContain('data-sale-price="$15,000.00"');
    expect(html).toContain('data-down-payment="$2,000.00"');
    expect(html).toMatch(/<details[^>]*id="outside-trade"(?![^>]*\bopen=)[^>]*>/);
    expect(html).toMatch(/<details[^>]*id="outside-packet"(?![^>]*\bopen=)[^>]*>/);
    expect(html).toMatch(/<label hidden=""><span>One-pay reference<\/span>/);
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Save &amp; continue to documents<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Complete outside finance packet<\/button>/);
  });

  it("shows a one-pay reference and retains all lender inputs for optional editing", () => {
    fixture.state.funding = { ...funding, fundingPath: "One pay", lenderName: "", approvalNumber: "", onePayReference: "WIRE-01" };
    const html = renderDesk();
    expect(html).toMatch(/<label><span>One-pay reference<\/span>/);
    expect(html).toMatch(/<label hidden=""><span>Lender \/ bank<\/span>/);
    expect(html).toContain('value="WIRE-01"');
    expect(html).toContain("Show all funding fields");
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Save &amp; continue to documents<\/button>/);
  });

  it("names the missing lender reference and prevents continuing while required terms are absent", () => {
    fixture.state.funding = { ...funding, approvalNumber: "" };
    const html = renderDesk();
    expect(html).toContain("To finish terms: Approval / draft #.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save &amp; continue to documents<\/button>/);
  });

  it("opens the document disclosure on the Documents tab and retains the original packet controls", () => {
    const html = renderDesk(true);
    expect(html).toContain('data-documents-mode="true"');
    expect(html).toMatch(/<details[^>]*id="outside-packet"[^>]*open=""/);
    expect(html).toContain("Open sale forms library");
    expect(html).toContain('data-document-type=');
    expect(html).not.toContain("Save &amp; continue to documents");
  });

  it("shows itemized fees and products and includes them once in funding", () => {
    fixture.state.terms = { ...terms, tradePayoff: "0" };
    fixture.state.outsideWorksheet = { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET, docFee: "300", titleFee: "50", registrationFee: "120", plateFee: "20", accessories: "500", warrantyPrice: "800", gapPrice: "400", vehicleTax: "700", productTax: "30", taxBasis: "Synthetic verified quote" };
    const html = renderDesk();
    expect(html).toContain("Government fees (title, registration &amp; fees)");
    expect(html).toMatch(/<details[^>]*id="outside-government-fees"(?![^>]*\bopen=)[^>]*>/);
    expect(html).toMatch(/<details[^>]*id="outside-optional-products"(?![^>]*\bopen=)[^>]*>/);
    expect(html).toContain('value="transferTax"');
    expect(html).toContain('value="tireWheelProtection"');
    expect(html).toContain('value="remoteStart"');
    expect(html).toMatch(/<input[^>]*aria-label="Select GAP product"[^>]*checked=""/);
    expect(html).toMatch(/<input[^>]*aria-label="Amount for GAP product"[^>]*value="400"/);
    expect(html).toContain("Extended warranty / service contract");
    expect(html).toContain("GAP product");
    expect(html).toContain('value="$15,920.00"');
    expect(html).toContain("Optional product agreements");
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Save &amp; continue to documents<\/button>/);
  });
  it("offers persistent multi-select checklists with editable amounts and separate sales tax", () => {
    fixture.state.terms = { ...terms, tradePayoff: "0" };
    fixture.state.outsideWorksheet = { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET, vehicleTax: "0", taxBasis: "Test quote" };
    fixture.state.outsideSelectedCharges = ["wheelageTax"];
    const html = renderDesk();
    expect(html).toContain("Choose government fees");
    expect(html).toContain("Choose products &amp; accessories");
    expect(html).toContain("Choose dealer fees");
    expect(html).toMatch(/<details[^>]*id="outside-sales-tax"(?![^>]*\bopen=)[^>]*>/);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*aria-label="Select County wheelage tax"[^>]*checked=""/);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*aria-label="Select Documentation fee"[^>]*checked=""/);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*aria-label="Select MN transfer tax"(?![^>]*checked)[^>]*>/);
    expect(html).toContain("$8.25");
    expect(html).not.toContain("Select Vehicle sales tax");
    expect(html).toMatch(/<input[^>]*inputMode="decimal"[^>]*aria-label="Amount for County wheelage tax"[^>]*placeholder="Enter amount"[^>]*value="0"/i);
    expect(html).toMatch(/<input[^>]*aria-label="Amount for Electric vehicle surcharge"[^>]*placeholder="Enter amount"[^>]*value=""/);
    expect(html).toMatch(/<input[^>]*aria-label="Amount for MN transfer tax"[^>]*placeholder="\$10\.00"[^>]*value=""/);
    expect(html).not.toMatch(/<input[^>]*aria-label="Amount for [^"]+"[^>]*(?:readonly|disabled)/i);
    expect(html.match(/aria-label="Amount for County wheelage tax"/g)).toHaveLength(1);
    expect(html).toContain('value="maintenancePlan"');
    expect(html).toMatch(/<input[^>]*aria-label="Select GAP product"(?![^>]*checked)[^>]*>/);
    expect(html).not.toContain('value="vehicleTax"');
    expect(html).toContain("Vehicle sales tax");
    expect(html).toContain('value="$13,300.00"');
  });
  it("keeps a saved custom amount checked and a waived documentation fee unchecked", () => {
    fixture.state.terms = { ...terms, tradePayoff: "0" };
    fixture.state.outsideWorksheet = { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET, titleFee: "45.50", docFee: "0", vehicleTax: "0", taxBasis: "Test quote" };
    fixture.state.outsideSelectedCharges = ["titleFee"];
    const html = renderDesk();
    expect(html).toMatch(/<input[^>]*aria-label="Select Title \/ transfer fees"[^>]*checked=""/);
    expect(html).toMatch(/<input[^>]*aria-label="Select Documentation fee"(?![^>]*checked)[^>]*>/);
    expect(html).toMatch(/<input[^>]*aria-label="Amount for Title \/ transfer fees"[^>]*value="45\.50"/);
    expect(html).toMatch(/<input[^>]*aria-label="Amount for Documentation fee"[^>]*placeholder="\$300\.00"[^>]*value=""/);
    expect(html).toContain('value="$13,045.50"');
  });
  it("keeps conditional descriptions next to selected other fees and optional products", () => {
    fixture.state.outsideWorksheet = { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET, otherFee: "20", otherFeeLabel: "Agreed service", otherProductPrice: "100", otherProductName: "Demo option", otherEquipment: "50", otherEquipmentName: "Demo equipment" };
    const html = renderDesk();
    expect(html).toContain('aria-label="Amount for Other dealer fee"');
    expect(html).toContain('value="Agreed service"');
    expect(html).toContain('value="Demo option"');
    expect(html).toContain('value="Demo equipment"');
    expect(html.match(/aria-label="Amount for Other dealer fee"/g)).toHaveLength(1);
  });
  it("blocks continuing until verified taxes are entered", () => {
    fixture.state.outsideWorksheet = { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET };
    const html = renderDesk();
    expect(html).toContain("Enter verified vehicle and product taxes");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save &amp; continue to documents<\/button>/);
  });
});
