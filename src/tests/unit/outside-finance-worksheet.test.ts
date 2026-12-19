import { describe, expect, it } from "vitest";
import { EMPTY_CASH_SALE } from "@/lib/cash-retail-sale";
import { calculateOutsideFinance, EMPTY_OUTSIDE_FINANCE_WORKSHEET, newOutsideFinanceWorksheet, outsideFinanceIssue, outsideFinancePaperwork, outsideFinanceWorksheet, OUTSIDE_GOVERNMENT_FEES, OUTSIDE_OPTIONAL_PRODUCTS, outsideChargeSelectionAmount } from "@/lib/outside-finance-worksheet";
import { savedDealSummary } from "@/lib/deal-saved-summary";

const worksheet = { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET, docFee: "300", titleFee: "50", registrationFee: "120", plateFee: "20", accessories: "500", warrantyPrice: "800", gapPrice: "400", vehicleTax: "700", productTax: "30", taxBasis: "Synthetic verified quote" };
describe("outside finance worksheet", () => {
  it("defaults new documentation fees without changing saved waived or missing fees", () => {
    expect(newOutsideFinanceWorksheet(null, false).docFee).toBe("300.00");
    expect(newOutsideFinanceWorksheet(null, true).docFee).toBe("0");
    expect(newOutsideFinanceWorksheet({ docFee: "0" }, true).docFee).toBe("0");
    expect(outsideFinanceWorksheet({ active: "true" }).docFee).toBe("");
  });
  it("adds selected fixed fees and removes them without charging variable quotes or unselected fees", () => {
    const w = newOutsideFinanceWorksheet(null, false);
    w.titleFee = outsideChargeSelectionAmount("titleFee", true)!;
    w.transferTax = outsideChargeSelectionAmount("transferTax", true)!;
    w.filingFee = outsideChargeSelectionAmount("filingFee", true)!;
    expect(calculateOutsideFinance("10000", "0", "0", w).fees).toBe(33025);
    expect(outsideChargeSelectionAmount("registrationFee", true)).toBeUndefined();
    expect(outsideChargeSelectionAmount("gapPrice", true)).toBeUndefined();
    w.titleFee = "9.00";
    expect(calculateOutsideFinance("10000", "0", "0", w).fees).toBe(33100);
    w.transferTax = outsideChargeSelectionAmount("transferTax", false)!;
    expect(calculateOutsideFinance("10000", "0", "0", w).fees).toBe(32100);
    w.docFee = outsideChargeSelectionAmount("docFee", false)!;
    expect(calculateOutsideFinance("10000", "0", "0", w).fees).toBe(2100);
  });
  it("includes all charges exactly once and agrees with sale paperwork", () => {
    const t = calculateOutsideFinance("10000", "2000", "0", worksheet);
    expect(t).toMatchObject({ total: 1292000, funded: 1092000, fees: 49000, taxes: 73000, products: 170000 });
    const packet = outsideFinancePaperwork(EMPTY_CASH_SALE, "10000", "2000", "0", worksheet);
    expect(packet.pricing.total).toBe(t.total);
    expect(packet.pricing.paid).toBe(0);
    expect(packet.funded).toBe("$10,920.00");
    expect(packet.rows).toContainEqual(["GAP product", "$400.00"]);
  });
  it("subtracts trade and rebate, then adds payoff", () => {
    const w = { ...worksheet, tradeAllowance: "1000", rebate: "500", tradeVin: "1NXBR32E85Z123456" };
    expect(outsideFinanceIssue("10000", "2000", "500", w)).toBeNull();
    expect(calculateOutsideFinance("10000", "2000", "500", w).funded).toBe(992000);
    expect(outsideFinancePaperwork(EMPTY_CASH_SALE, "10000", "2000", "500", w).pricing.total).toBe(1192000);
  });
  it("rejects malformed values, missing tax basis, excessive down payment and unlinked trade", () => {
    expect(outsideFinanceIssue("10000", "2000", "0", { ...worksheet, gapPrice: "-20" })).toMatch(/non-negative/);
    expect(outsideFinanceIssue("10000", "2000", "0", { ...worksheet, taxBasis: "" })).toMatch(/verified/);
    expect(outsideFinanceIssue("10000", "20000", "0", worksheet)).toMatch(/exceed/);
    expect(outsideFinanceIssue("10000", "2000", "500", worksheet)).toMatch(/trade allowance/);
    expect(outsideFinanceIssue("10000", "0", "0", { ...worksheet, accessories: "5000", rebate: "11000" })).toMatch(/Rebate cannot exceed/);
  });
  it("preserves legacy figures until itemization is enabled, and reads persisted new totals", () => {
    expect(newOutsideFinanceWorksheet({ ...EMPTY_CASH_SALE, docFee: "250", titleFee: "20" }, true)).toMatchObject({ active: "false", docFee: "250", titleFee: "$20.00" });
    const record = { id: "synthetic", revision: 1, updatedAt: "2026-12-19", customerName: "Demo", vehicleReference: "DEMO", pathway: "outside-finance-one-pay", snapshot: { "desk:form": { amount: "1" }, "outside-finance-one-pay:terms": { salePrice: "10000", downPayment: "2000", tradePayoff: "0" }, "outside-finance-one-pay:outsideWorksheet": worksheet } };
    expect(savedDealSummary(record).highlights).toContainEqual({ label: "Expected outside funding", value: "$10,920.00", emphasis: true });
  });
  it("restores old snapshots without new charges and adds selected catalog amounts exactly once", () => {
    const old = outsideFinanceWorksheet({ active: "true", docFee: "300", titleFee: "50", registrationFee: "120", plateFee: "20", accessories: "500", warrantyPrice: "800", gapPrice: "400", vehicleTax: "700", productTax: "30", taxBasis: "Quote" });
    expect(calculateOutsideFinance("10000", "2000", "0", old).funded).toBe(1092000);
    const w = { ...old, transferTax: "10", filingFee: "12", technologyFee: "2.25", publicSafetyFee: "3.50", wheelageTax: "20", tireWheelProtection: "300", remoteStart: "250" };
    const t = calculateOutsideFinance("10000", "2000", "0", w);
    expect(t).toMatchObject({ government: 23775, fees: 53775, products: 225000, funded: 1151775 });
    const packet = outsideFinancePaperwork(EMPTY_CASH_SALE, "10000", "2000", "0", w);
    expect(packet.pricing.total).toBe(t.total);
    expect(packet.facts.registrationFee).toBe("$140.00");
    expect(packet.facts.accessories).toBe("$750.00");
    expect(packet.rows).toContainEqual(["Tire & wheel protection", "$300.00"]);
    expect(packet.rows).toContainEqual(["Title / transfer / plate item: MN transfer tax", "$10.00"]);
    expect(packet.rows).toContainEqual(["Registration item: County wheelage tax", "$20.00"]);
    expect(Object.keys(OUTSIDE_GOVERNMENT_FEES)).not.toContain("vehicleTax");
    expect(Object.keys(OUTSIDE_GOVERNMENT_FEES)).not.toContain("docFee");
    expect(Object.keys(OUTSIDE_OPTIONAL_PRODUCTS)).not.toContain("productTax");
    expect(outsideFinanceIssue("10000", "2000", "0", { ...w, otherEquipment: "200" })).toMatch(/Describe the other installed equipment/);
  });
});
