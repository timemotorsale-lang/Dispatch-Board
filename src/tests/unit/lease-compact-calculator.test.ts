import { describe, expect, it } from "vitest";
import { calculateLeaseToOwn, isLegacyLeasePoa, leaseAgreementCalculationError, leaseCalculatorInputFromFields, leaseSigningCashSplit, type LeaseToOwnCalculatorInput } from "@/lib/lease-to-own-form-packet";
const input: LeaseToOwnCalculatorInput = { agreedPriceCents: 2000000, additionalItemsCents: 0, capitalizedCostReductionCents: 300000, contractLength: 36, documentPreparationFeeCents: 30000, gpsCostCents: 0, multiplierBasisPoints: 20000, originationFeeCents: 0, otherRoadWorthyCostCents: 0, paymentFrequency: "Monthly", registrationFeeCents: 51600, salesTaxRateBasisPoints: 687.5, titleFeeCents: 10280, warrantyCostCents: 0, wholesaleCostCents: 1000000 };
describe("compact lease price and exact payments", () => {
  it("splits a $9,000 signing target without changing the $500 monthly lease payment", () => {
    const fields = { agreedPrice: "30000", signingPaymentMode: "DOWN_PAYMENT", downPayment: "9000", calculationMode: "PAYMENT_AMOUNT", targetPayment: "500" };
    const split = { ...fields, signingCashReceived: "$7,500.00", deferredPaymentCount: "3", deferredPaymentFrequency: "BiWeekly" };
    const original = calculateLeaseToOwn(leaseCalculatorInputFromFields(fields));
    expect(calculateLeaseToOwn(leaseCalculatorInputFromFields(split))).toEqual(original);
    expect(original).toMatchObject({ cashDueAtSigningCents: 900000, totalPeriodicPaymentCents: 50000 });
    expect(leaseSigningCashSplit(split, 900000)).toEqual({
      active: true, deferredCents: 150000, count: 3, regularCents: 50000, finalCents: 50000, frequency: "BiWeekly"
    });
  });
  it("keeps deferred installments exact to the cent and rejects incomplete or invalid terms", () => {
    const split = { signingCashReceived: "7500", deferredPaymentCount: "3", deferredPaymentFrequency: "BiWeekly" };
    expect(leaseSigningCashSplit(split, 900001)).toMatchObject({ deferredCents: 150001, regularCents: 50000, finalCents: 50001 });
    expect(leaseSigningCashSplit({ ...split, signingCashReceived: "9001" }, 900000)).toMatchObject({ error: expect.stringContaining("between zero") });
    expect(leaseSigningCashSplit({ ...split, deferredPaymentCount: "1.5" }, 900000)).toMatchObject({ error: expect.stringContaining("whole number") });
    expect(leaseSigningCashSplit({ ...split, deferredPaymentFrequency: "" }, 900000)).toMatchObject({ error: expect.stringContaining("how often") });
    expect(leaseSigningCashSplit(split, undefined)).toMatchObject({ error: expect.stringContaining("deferred down payment here") });
    expect(leaseSigningCashSplit({}, 900000)).toEqual({ active: false });
  });
  it("derives an empty signing target and supports dollars per payment without overriding a typed target", () => {
    const split = { agreedPrice: "19895", calculationMode: "PAYMENT_AMOUNT", targetPayment: "500",
      signingCashReceived: "7500", deferredDownPayment: "1500", deferredPaymentMode: "AMOUNT",
      deferredPaymentAmount: "500", deferredPaymentFrequency: "BiWeekly" };
    const input = leaseCalculatorInputFromFields(split);
    expect(input).toMatchObject({ signingPaymentMode: "DOWN_PAYMENT", downPaymentCents: 900000 });
    expect(calculateLeaseToOwn(input)).toMatchObject({ cashDueAtSigningCents: 900000, totalPeriodicPaymentCents: 50000 });
    expect(leaseSigningCashSplit(split, input.downPaymentCents)).toMatchObject({ deferredCents: 150000, count: 3, regularCents: 50000, finalCents: 50000 });
    expect(leaseSigningCashSplit({ ...split, deferredPaymentAmount: "600" }, 900000)).toMatchObject({ count: 3, regularCents: 60000, finalCents: 30000 });
    const explicit = leaseCalculatorInputFromFields({ ...split, signingPaymentMode: "DOWN_PAYMENT", downPayment: "9100" });
    expect(explicit.downPaymentCents).toBe(910000);
    expect(leaseSigningCashSplit(split, explicit.downPaymentCents)).toMatchObject({ error: expect.stringContaining("must equal the signing target") });
  });
  it.each([150000, 350000])("applies the trade payoff of %s cents only to cash due, not the lease balance", tradePayoffCents => {
    const base = calculateLeaseToOwn(input);
    const values = { ...input, tradeAllowanceCents: 250000, tradePayoffCents };
    const output = calculateLeaseToOwn(values);
    expect(output.netTradeEquityCents).toBe(250000 - tradePayoffCents);
    expect(output.cashDueAtSigningCents).toBe(base.amountDueAtSigningCents - output.netTradeEquityCents);
    expect(output.totalPeriodicPaymentCents).toBe(base.totalPeriodicPaymentCents);
    expect(output.totalOfPaymentsCents).toBe(base.totalOfPaymentsCents);
    expect(leaseAgreementCalculationError(values, output)).toBeNull();
  });
  it.each(["TERM", "PAYMENT_AMOUNT"] as const)("uses cash plus net trade equity to solve the %s calculation", calculationMode => {
    const values = leaseCalculatorInputFromFields({ agreedPrice: "20000", calculationMode, targetPayment: "500",
      signingPaymentMode: "DOWN_PAYMENT", downPayment: "5000", tradeAllowance: "2500", tradePayoff: "1500" });
    const output = calculateLeaseToOwn(values);
    expect(output.netTradeEquityCents).toBe(100000);
    expect(output.tradeCreditAppliedCents).toBe(100000);
    expect(output.cashDueAtSigningCents).toBe(500000);
    expect(output.amountDueAtSigningCents).toBe(600000);
    expect(leaseAgreementCalculationError(values, output)).toBeNull();
  });
  it("rejects invalid trade figures and unapplied positive equity before generating forms", () => {
    expect(leaseAgreementCalculationError({ ...input, tradePayoffCents: -1 })).toMatch(/nonnegative trade/);
    expect(leaseAgreementCalculationError({ ...input, tradeAllowanceCents: 1000000 })).toMatch(/exceeds the lease signing total/);
  });
  it("distinguishes archived HTML title authority from the revised Limited POA PDF", () => {
    expect(isLegacyLeasePoa({ formId: "power-of-attorney", contentType: "text/html" })).toBe(true);
    expect(isLegacyLeasePoa({ formId: "power-of-attorney", contentType: "application/pdf" })).toBe(true);
    expect(isLegacyLeasePoa({ formId: "power-of-attorney", contentType: "application/pdf", contentBase64: "JVBERi0=" })).toBe(false);
    expect(isLegacyLeasePoa({ formId: "lease-summary", contentType: "text/html" })).toBe(false);
  });
  it("matches the existing half-price times two calculator without mutating the saved costs", () => {
    const before = structuredClone(input);
    expect(calculateLeaseToOwn(input)).toEqual(calculateLeaseToOwn({ ...input, agreedPriceCents: undefined }));
    expect(input).toEqual(before);
  });
  it("uses the full agreed price once, with a derived half-price base and no duplicated vehicle extras", () => {
    const output = calculateLeaseToOwn({ ...input, agreedPriceCents: 2999999, wholesaleCostCents: 500000, gpsCostCents: 20000, additionalItemsCents: 100000 });
    expect(output.subtotalCents).toBe(1500000); expect(output.grossCapitalizedCostCents).toBe(2999999); expect(output.grossCapitalizedCostTotalCents).toBe(2999999);
  });
  it.each([30000, 50000])("preserves the selected %s-cent payment under both signing modes", targetPaymentCents => {
    for (const signingPaymentMode of ["CAPITALIZED_REDUCTION", "DOWN_PAYMENT"] as const) {
      for (const paymentFrequency of ["Monthly", "Weekly", "BiWeekly"] as const) {
        const values = { ...input, calculationMode: "PAYMENT_AMOUNT" as const, targetPaymentCents, signingPaymentMode, downPaymentCents: 500000, paymentFrequency };
        const result = calculateLeaseToOwn(values);
        expect(result.basePeriodicPaymentCents).toBe(targetPaymentCents); expect(result.totalPeriodicPaymentCents).toBe(targetPaymentCents);
        expect(result.finalPeriodicPaymentCents).toBeGreaterThan(0); expect(result.finalPeriodicPaymentCents).toBeLessThanOrEqual(targetPaymentCents);
        expect((result.contractLength - 1) * targetPaymentCents + result.finalPeriodicPaymentCents).toBe(result.totalBasePeriodicPaymentsCents);
        expect(result.amountDueAtSigningCents + result.totalBasePeriodicPaymentsCents - result.firstPeriodicPaymentCents + result.renewalRegistrationCount * values.registrationFeeCents).toBe(result.totalOfPaymentsCents);
        if (signingPaymentMode === "DOWN_PAYMENT") expect(result.amountDueAtSigningCents).toBe(500000);
        expect(leaseAgreementCalculationError(values, result)).toBeNull();
      }
    }
  });
  it("does not overcollect when the only payment is a smaller final balance", () => {
    const result = calculateLeaseToOwn({ ...input, calculationMode: "PAYMENT_AMOUNT", targetPaymentCents: 5000000 });
    expect(result.contractLength).toBe(1); expect(result.firstPeriodicPaymentCents).toBe(result.finalPeriodicPaymentCents);
    expect(result.amountDueAtSigningCents).toBe(result.capitalizedCostReductionCents + result.costsTaxesFeesCents + result.totalBasePeriodicPaymentsCents);
  });
  it("adds upfront charges and a refundable deposit without changing monthly payments or cap cost", () => {
    const baseline = calculateLeaseToOwn(input);
    const result = calculateLeaseToOwn({ ...input, securityDepositCents: 25000, otherUpfrontChargesCents: 1500 });
    expect(result.amountDueAtSigningCents).toBe(baseline.amountDueAtSigningCents + 26500);
    expect(result.adjustedCapitalizedCostCents).toBe(baseline.adjustedCapitalizedCostCents);
    expect(result.totalPeriodicPaymentCents).toBe(baseline.totalPeriodicPaymentCents);
    expect(result.totalOfPaymentsCents).toBe(baseline.totalOfPaymentsCents + 1500);
  });
  it("retains the signing cash and monthly payment on a saved legacy cash-target deal", () => {
    const legacy = calculateLeaseToOwn(leaseCalculatorInputFromFields({ agreedPrice: "20000", signingPaymentMode: "DOWN_PAYMENT", downPayment: "5000", registrationFee: "516" }));
    expect(legacy.amountDueAtSigningCents).toBe(500000);
    expect(legacy.totalPeriodicPaymentCents).toBe(43302);
  });
});
