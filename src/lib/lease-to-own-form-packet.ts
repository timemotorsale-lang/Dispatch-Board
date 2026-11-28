import { LIMITED_POA_ID } from "./sales-document-pathways";
import { isValidVin } from "./vin";

export type LeaseToOwnFormCategory = "Required" | "Conditional";

export function isLegacyLeasePoa(document: { formId: string; contentType?: string; contentBase64?: string }) {
  return document.formId === LIMITED_POA_ID && (document.contentType !== "application/pdf" || !document.contentBase64);
}

export type LeaseToOwnFormItem = {
  basis: string;
  category: LeaseToOwnFormCategory;
  description: string;
  fieldMappings: string[];
  id: string;
  label: string;
  templatePath?: string;
  sourceFileName: string;
  trigger: string;
};

export type LeasePaymentFrequency = "Weekly" | "BiWeekly" | "Monthly";

export type LeaseToOwnCalculatorInput = {
  agreedPriceCents?: number;
  calculationMode?: "TERM" | "PAYMENT_AMOUNT";
  targetPaymentCents?: number;
  additionalItemsCents: number;
  capitalizedCostReductionCents: number;
  contractLength: number;
  documentPreparationFeeCents: number;
  securityDepositCents?: number;
  otherUpfrontChargesCents?: number;
  downPaymentCents?: number;
  tradeAllowanceCents?: number;
  tradePayoffCents?: number;
  signingPaymentMode?: "DOWN_PAYMENT" | "CAPITALIZED_REDUCTION";
  gpsCostCents: number;
  multiplierBasisPoints: number;
  originationFeeCents: number;
  otherRoadWorthyCostCents: number;
  paymentFrequency: LeasePaymentFrequency;
  registrationFeeCents: number;
  salesTaxRateBasisPoints: number;
  titleFeeCents: number;
  warrantyCostCents: number;
  wholesaleCostCents: number;
};

export type LeaseToOwnCalculatorOutput = {
  contractLength: number;
  adjustedCapitalizedCostCents: number;
  amountDueAtSigningCents: number;
  cashDueAtSigningCents: number;
  netTradeEquityCents: number;
  tradeCreditAppliedCents: number;
  applicableTaxesCents: number;
  basePeriodicPaymentCents: number;
  capitalizedCostReductionCents: number;
  costsTaxesFeesCents: number;
  dealerGrossProfitCents: number;
  depreciationAndAmortizedAmountCents: number;
  estimatedFeesAndTaxesOverTermCents: number;
  grossCapitalizedCostCents: number;
  grossCapitalizedCostTotalCents: number;
  residualValueCents: number;
  renewalRegistrationCount: number;
  subtotalCents: number;
  totalBasePeriodicPaymentsCents: number;
  totalOfAllPeriodicPaymentsCents: number;
  totalOfPaymentsCents: number;
  totalPeriodicPaymentCents: number;
  finalPeriodicPaymentCents: number;
  firstPeriodicPaymentCents: number;
  signingShortfallCents: number;
};

export const LEASE_TO_OWN_FORM_PACKET: LeaseToOwnFormItem[] = [
  {
    basis: "Calculator-driven customer lease summary",
    category: "Required",
    description: "Customer overview of signing costs, payment schedule, purchase option, and responsibilities.",
    fieldMappings: ["Lessee", "Vehicle", "Signing breakdown", "Payment schedule", "Purchase option"],
    id: "lease-summary",
    label: "Lease Summary",
    sourceFileName: "Lease Summary.pdf",
    trigger: "Every lease-to-own packet"
  },
  {
    basis: "Dealership lease-to-own master lease template",
    category: "Required",
    description: "Primary lease agreement with lessor, lessee, vehicle, payment schedule, lease signing amount, and disclosures.",
    fieldMappings: ["Lessee", "Co-lessee", "Vehicle", "VIN", "Color", "Odometer", "Payment schedule", "Amount due at signing"],
    id: "w2-lease",
    label: "W2 lease agreement",
    sourceFileName: "W2 Lease (3) 07-24-2013-S.pdf",
    templatePath: "/forms/lease-to-own/w2-lease.pdf",
    trigger: "Every lease-to-own vehicle"
  },
  {
    basis: "Dealer insurance binder request",
    category: "Required",
    description: "Insurance binder request for the leased vehicle before delivery.",
    fieldMappings: ["Lessee", "Vehicle", "VIN", "Insurance company", "Agent", "Effective date"],
    id: "insurance-binder",
    label: "Insurance binder request",
    sourceFileName: "Time Motor Sales, Inc Insurance Binder.pdf",
    templatePath: "/forms/lease-to-own/insurance-binder.pdf",
    trigger: "Before delivery"
  },
  {
    basis: "Lease addenda control sheet",
    category: "Required",
    description: "Exhibit A list of required and optional lease addenda selected for the deal.",
    fieldMappings: ["Lessee", "Co-lessee", "Owner/lessor", "Selected addenda", "Date"],
    id: "exhibit-a-addenda",
    label: "Exhibit A - list of addenda",
    sourceFileName: "Copy of 03-Exhibit A List Of ADDENDA 04-12-2013-S.pdf",
    templatePath: "/forms/lease-to-own/exhibit-a-addenda.pdf",
    trigger: "Every lease-to-own packet"
  },
  {
    basis: "Binding arbitration agreement template",
    category: "Required",
    description: "Arbitration agreement tied to the leased motor vehicle and lease execution date.",
    fieldMappings: ["Owner/lessor", "Lessee", "Co-lessee", "Vehicle", "VIN", "Execution date"],
    id: "binding-arbitration",
    label: "Binding arbitration agreement",
    sourceFileName: "04-Binding Arbitration Agreement 01-13-2012-S.pdf",
    templatePath: "/forms/lease-to-own/binding-arbitration.pdf",
    trigger: "Every lease-to-own packet"
  },
  {
    basis: "Excluded driver addendum template",
    category: "Required",
    description: "Driver exclusion acknowledgement for the lease packet.",
    fieldMappings: ["Owner/lessor", "Lessee", "Co-lessee", "Date"],
    id: "excluded-driver",
    label: "Excluded driver addendum",
    sourceFileName: "05-Excluded Driver Addendum 03-01-2013-S.pdf",
    templatePath: "/forms/lease-to-own/excluded-driver.pdf",
    trigger: "Every lease-to-own packet"
  },
  {
    basis: "Vehicle inspection form template",
    category: "Required",
    description: "Inspection record for initial condition, mileage, color, VIN, and return condition.",
    fieldMappings: ["Vehicle", "Color", "VIN", "Initial mileage", "Inspection date"],
    id: "vehicle-inspection",
    label: "Vehicle inspection form",
    sourceFileName: "02-Vehicle Inspection Form 09-2013.pdf",
    templatePath: "/forms/lease-to-own/vehicle-inspection.pdf",
    trigger: "Before delivery"
  },
  {
    basis: "Time Motor Sales Limited POA, pending Minnesota legal and DVS acceptance review",
    category: "Conditional",
    description: "Review copy for specific permitted title and registration acts. Use the separate official Secure POA workflow when required.",
    fieldMappings: ["Lessee", "Co-lessee", "Vehicle", "VIN", "Title/registration authority", "Date"],
    id: LIMITED_POA_ID,
    label: "Limited Motor Vehicle Power of Attorney",
    sourceFileName: "Limited Motor Vehicle Power of Attorney.pdf",
    trigger: "Review for permitted title or registration transactions"
  },
  {
    basis: "Dealership credit underwriting and account servicing control",
    category: "Required",
    description: "Customer-provided personal references for buyers or lessees purchasing on payments, including contact details, relationship, contact consent, and verification notes.",
    fieldMappings: ["Lessee", "Co-lessee", "Reference names", "Reference phone numbers", "Relationship", "Permission to contact", "Verification notes"],
    id: "personal-references",
    label: "Personal references and verification form",
    sourceFileName: "Generated personal references and verification form",
    trigger: "Every lease-to-own or vehicle payment purchase"
  },
  {
    basis: "GPS disclosure addendum template",
    category: "Conditional",
    description: "GPS disclosure addendum when GPS tracking or related device disclosure applies.",
    fieldMappings: ["Owner/lessor", "Lessee", "Vehicle", "VIN", "Lease date"],
    id: "gps-disclosure",
    label: "GPS disclosure addendum",
    sourceFileName: "06-GPS Disclosure Addendum 01-06-2012-S.pdf",
    templatePath: "/forms/lease-to-own/gps-disclosure.pdf",
    trigger: "GPS installed or disclosed"
  },
  {
    basis: "KAP fleet warranty engine/transmission addendum",
    category: "Conditional",
    description: "Warranty addendum with vehicle, mileage, and approved service facility details.",
    fieldMappings: ["Vehicle", "VIN", "Mileage", "Service facility", "Lessee", "Owner/lessor"],
    id: "kap-warranty",
    label: "KAP fleet warranty addendum",
    sourceFileName: "07-KAP-Fleet Warranty Engine-Trans Addendum 06-23-2016-S.pdf",
    templatePath: "/forms/lease-to-own/kap-warranty.pdf",
    trigger: "KAP warranty included"
  },
  {
    basis: "Dealer voluntary warranty and optional return policy; statutory rights preserved",
    category: "Required",
    description: "Engine/transmission coverage for 30 days or 1,000 miles, plus a 24-hour optional return with an $875 restocking fee.",
    id: "lease-engine-transmission-warranty-return",
    label: "Engine / transmission warranty and one-day return",
    sourceFileName: "Dealer Engine Transmission Warranty.pdf",
    fieldMappings: ["Lessee", "Vehicle", "VIN", "Delivery time", "Odometer", "Warranty expiration", "Return deadline"],
    trigger: "Every lease-to-own delivery"
  }
];

export function requiredLeaseToOwnFormIds() {
  return LEASE_TO_OWN_FORM_PACKET.filter((form) => form.category === "Required").map((form) => form.id);
}

export function allLeaseToOwnFormIds() {
  return LEASE_TO_OWN_FORM_PACKET.map((form) => form.id);
}

export function leaseRenewalRegistrationCount(frequency: LeasePaymentFrequency, contractLength: number) {
  const thresholds: Record<LeasePaymentFrequency, number[]> = {
    BiWeekly: [27, 53, 79, 105, 131],
    Monthly: [13, 25, 37, 49, 61],
    Weekly: [53, 105, 157, 209, 261]
  };
  return thresholds[frequency].filter((threshold) => contractLength >= threshold).length;
}

function roundCents(value: number) {
  return Math.round(Number.isFinite(value) ? value : 0);
}

export function leaseCalculationInputs(input: LeaseToOwnCalculatorInput): LeaseToOwnCalculatorInput {
  if (input.agreedPriceCents === undefined) return input;
  return { ...input, wholesaleCostCents: roundCents(input.agreedPriceCents / 2), multiplierBasisPoints: 20000, gpsCostCents: 0, warrantyCostCents: 0, otherRoadWorthyCostCents: 0, additionalItemsCents: 0 };
}

export function calculateLeaseToOwn(input: LeaseToOwnCalculatorInput): LeaseToOwnCalculatorOutput {
  input = leaseCalculationInputs(input);
  if (input.calculationMode === "PAYMENT_AMOUNT") input = resolveLeasePaymentTerm(input);
  const subtotalCents = input.wholesaleCostCents + input.gpsCostCents + input.warrantyCostCents + input.otherRoadWorthyCostCents;
  const grossCapitalizedCostCents = typeof input.agreedPriceCents === "number" ? roundCents(input.agreedPriceCents) : roundCents((subtotalCents * input.multiplierBasisPoints) / 10000);
  const grossCapitalizedCostTotalCents = grossCapitalizedCostCents + input.additionalItemsCents;
  const residualValueCents = roundCents(grossCapitalizedCostCents * 0.101);
  const taxBaseBeforeReductionCents = input.documentPreparationFeeCents + input.originationFeeCents + grossCapitalizedCostTotalCents - residualValueCents;
  const applicableTaxesCents = roundCents((taxBaseBeforeReductionCents * input.salesTaxRateBasisPoints) / 10000);
  const costsTaxesFeesCents = input.titleFeeCents + input.registrationFeeCents + input.documentPreparationFeeCents + input.originationFeeCents + applicableTaxesCents;
  const securityDepositCents = input.securityDepositCents ?? 0;
  const otherUpfrontChargesCents = input.otherUpfrontChargesCents ?? 0;
  const upfrontCostsCents = costsTaxesFeesCents + securityDepositCents + otherUpfrontChargesCents;
  const netTradeEquityCents = (input.tradeAllowanceCents ?? 0) - (input.tradePayoffCents ?? 0);
  const signingFundsCents = (input.downPaymentCents ?? 0) + netTradeEquityCents;
  const hasDownPayment = input.signingPaymentMode === "DOWN_PAYMENT" || (input.signingPaymentMode !== "CAPITALIZED_REDUCTION" && typeof input.downPaymentCents === "number" && Number.isFinite(input.downPaymentCents) && input.downPaymentCents > 0);
  // Signing cash includes the first payment. Solve cash = fees + reduction + (depreciation - reduction) / term.
  const capitalizedCostReductionCents = hasDownPayment
    ? input.calculationMode === "PAYMENT_AMOUNT" ? Math.max(0, roundCents(signingFundsCents - upfrontCostsCents - (input.targetPaymentCents ?? 0))) : Math.max(0, roundCents(input.contractLength > 1
      ? ((signingFundsCents - upfrontCostsCents) * input.contractLength - (grossCapitalizedCostTotalCents - residualValueCents)) / (input.contractLength - 1)
      : 0))
    : input.capitalizedCostReductionCents;
  const adjustedCapitalizedCostCents = grossCapitalizedCostTotalCents - capitalizedCostReductionCents;
  const depreciationAndAmortizedAmountCents = adjustedCapitalizedCostCents - residualValueCents;
  const totalBasePeriodicPaymentsCents = depreciationAndAmortizedAmountCents;
  const basePeriodicPaymentCents = input.calculationMode === "PAYMENT_AMOUNT" ? roundCents(input.targetPaymentCents ?? 0) : roundCents(input.contractLength > 0 ? totalBasePeriodicPaymentsCents / input.contractLength : 0);
  const totalPeriodicPaymentCents = basePeriodicPaymentCents;
  const totalOfAllPeriodicPaymentsCents = totalBasePeriodicPaymentsCents;
  const finalPeriodicPaymentCents = Number.isInteger(input.contractLength) && input.contractLength > 0
    ? totalBasePeriodicPaymentsCents - totalPeriodicPaymentCents * (input.contractLength - 1)
    : totalPeriodicPaymentCents;
  const renewalRegistrationCount = leaseRenewalRegistrationCount(input.paymentFrequency, input.contractLength);
  const additionalRegistrationFeesCents = input.registrationFeeCents * renewalRegistrationCount;
  const estimatedFeesAndTaxesOverTermCents = input.titleFeeCents + input.registrationFeeCents + applicableTaxesCents + additionalRegistrationFeesCents;
  const firstPeriodicPaymentCents = input.contractLength === 1 ? finalPeriodicPaymentCents : totalPeriodicPaymentCents;
  const amountDueAtSigningCents = capitalizedCostReductionCents + upfrontCostsCents + firstPeriodicPaymentCents;
  const cashDueAtSigningCents = Math.max(0, amountDueAtSigningCents - netTradeEquityCents);
  const tradeCreditAppliedCents = Math.min(Math.max(0, netTradeEquityCents), Math.max(0, amountDueAtSigningCents));
  const signingShortfallCents = hasDownPayment ? Math.max(0, cashDueAtSigningCents - roundCents(input.downPaymentCents ?? 0)) : 0;
  const totalOfPaymentsCents = estimatedFeesAndTaxesOverTermCents + totalBasePeriodicPaymentsCents + capitalizedCostReductionCents + input.documentPreparationFeeCents + input.originationFeeCents + otherUpfrontChargesCents;
  const dealerGrossProfitCents = totalBasePeriodicPaymentsCents + residualValueCents + capitalizedCostReductionCents + input.documentPreparationFeeCents + input.originationFeeCents - subtotalCents;

  return {
    contractLength: input.contractLength,
    adjustedCapitalizedCostCents,
    amountDueAtSigningCents,
    cashDueAtSigningCents,
    netTradeEquityCents,
    tradeCreditAppliedCents,
    applicableTaxesCents,
    basePeriodicPaymentCents,
    capitalizedCostReductionCents,
    costsTaxesFeesCents,
    dealerGrossProfitCents,
    depreciationAndAmortizedAmountCents,
    estimatedFeesAndTaxesOverTermCents,
    grossCapitalizedCostCents,
    grossCapitalizedCostTotalCents,
    residualValueCents,
    renewalRegistrationCount,
    subtotalCents,
    totalBasePeriodicPaymentsCents,
    totalOfAllPeriodicPaymentsCents,
    totalOfPaymentsCents,
    totalPeriodicPaymentCents,
    finalPeriodicPaymentCents, firstPeriodicPaymentCents,
    signingShortfallCents
  };
}

export function resolveLeasePaymentTerm(input: LeaseToOwnCalculatorInput): LeaseToOwnCalculatorInput {
  if (input.calculationMode !== "PAYMENT_AMOUNT") return input;
  const target = input.targetPaymentCents ?? 0;
  const seed = calculateLeaseToOwn({ ...input, calculationMode: "TERM", contractLength: 2 });
  const balance = seed.grossCapitalizedCostTotalCents - seed.residualValueCents;
  const signingCashMode = input.signingPaymentMode === "DOWN_PAYMENT" ||
    (input.signingPaymentMode !== "CAPITALIZED_REDUCTION" && (input.downPaymentCents ?? 0) > 0);
  const availableCash = (input.downPaymentCents ?? 0) + seed.netTradeEquityCents - seed.costsTaxesFeesCents - (input.securityDepositCents ?? 0) - (input.otherUpfrontChargesCents ?? 0);
  // Cash includes the first payment: remaining balance / (term - 1) determines the payment.
  const term = !Number.isFinite(target) || target < 1 ? 0 : signingCashMode
    ? availableCash >= target && availableCash < balance
      ? Math.max(2, Math.ceil(1 + (balance - availableCash) / target))
      : 0
    : Math.max(1, Math.ceil((balance - input.capitalizedCostReductionCents) / target));
  return { ...input, contractLength: term };
}

export function leaseNextPaymentDate(agreementDate: string, frequency: LeasePaymentFrequency) {
  const date = new Date(agreementDate);
  if (frequency === "Monthly") {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 1);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));
  } else date.setUTCDate(date.getUTCDate() + (frequency === "Weekly" ? 7 : 14));
  return date.toISOString().slice(0, 10);
}

export function leaseAgreementCalculationError(input: LeaseToOwnCalculatorInput, output = calculateLeaseToOwn(input)): string | null {
  input = leaseCalculationInputs(input);
  if (input.agreedPriceCents !== undefined && (!Number.isSafeInteger(input.agreedPriceCents) || input.agreedPriceCents <= 0)) return "Enter a valid positive agreed price.";
  if ([input.tradeAllowanceCents ?? 0, input.tradePayoffCents ?? 0].some(value => !Number.isSafeInteger(value) || value < 0)) return "Enter valid, nonnegative trade allowance and loan payoff amounts.";
  if (input.calculationMode === "PAYMENT_AMOUNT") {
    if (!Number.isSafeInteger(input.targetPaymentCents) || (input.targetPaymentCents ?? 0) < 1) return "Enter a positive target payment amount.";
    if (output.contractLength === 0) return "The signing cash must cover fees and the selected first payment, and leave a positive lease payment balance.";
  }
  if (!Number.isSafeInteger(output.contractLength) || output.contractLength < 1) return "Enter a whole number of lease payments before generating the agreement.";
  if (Object.entries(input).some(([key, value]) =>
    !(key === "targetPaymentCents" && input.calculationMode !== "PAYMENT_AMOUNT") &&
    !(key === "contractLength" && input.calculationMode === "PAYMENT_AMOUNT") &&
    typeof value === "number" && (!Number.isFinite(value) || value < 0)
  )) return "Lease amounts and rates must be valid, nonnegative numbers.";
  if (output.grossCapitalizedCostCents <= 0 || output.totalBasePeriodicPaymentsCents <= 0 || output.finalPeriodicPaymentCents <= 0) return "Enter a vehicle value and signing amount that leave a positive lease payment balance.";
  if (output.netTradeEquityCents > output.tradeCreditAppliedCents) return "Trade equity exceeds the lease signing total. Adjust the capitalized cost reduction before generating the agreement.";
  if (output.signingShortfallCents > 1) return "The signing cash and trade credit must cover fees, taxes, the first payment, and any remaining trade payoff.";
  return null;
}

export function leaseTradeVinError(facts: Record<string, unknown>, input: LeaseToOwnCalculatorInput): string | null {
  const vin = typeof facts.tradeVin === "string" ? facts.tradeVin.trim().toUpperCase() : "";
  if ((facts.tradeVin != null && typeof facts.tradeVin !== "string") || (vin && !isValidVin(vin))) {
    return "Enter a valid 17-character trade-in VIN with the correct check digit. Verify it against the vehicle or title.";
  }
  const hasTrade = input.tradeAllowanceCents || input.tradePayoffCents ||
    [facts.tradeYear, facts.tradeMake, facts.tradeModel].some(value => typeof value === "string" && value.trim());
  return hasTrade && !vin ? "Enter the trade-in VIN before generating the lease packet." : null;
}

export const DEFAULT_LEASE_CALCULATOR_FIELDS = {
  agreedPrice: "", calculationMode: "TERM" as "TERM" | "PAYMENT_AMOUNT", targetPayment: "$250.00", additionalItems: "$0.00",
  capitalizedCostReduction: "$0.00", contractLength: "36", documentPreparationFee: "$300.00", downPayment: "$0.00",
  gpsCost: "$0.00", multiplier: "2.00", originationFee: "$0.00", otherRoadWorthyCost: "$0.00",
  paymentFrequency: "Monthly" as LeasePaymentFrequency, registrationFee: "$516.00", salesTaxRate: "6.875",
  signingPaymentMode: "CAPITALIZED_REDUCTION" as "DOWN_PAYMENT" | "CAPITALIZED_REDUCTION", titleFee: "$102.80",
  warrantyCost: "$0.00", wholesaleCost: "$0.00", securityDeposit: "$0.00", otherUpfrontCharges: "$0.00",
  tradeAllowance: "", tradePayoff: "",
  signingCashReceived: "", deferredDownPayment: "", deferredPaymentMode: "COUNT",
  deferredPaymentCount: "", deferredPaymentAmount: "", deferredPaymentFrequency: ""
};

function splitMoney(value: string | undefined): number {
  const text = (value ?? "").trim().replace(/[$,]/g, "");
  const cents = /^\d+(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : NaN;
  return Number.isSafeInteger(cents) ? cents : NaN;
}

export function leaseSigningTargetFromSplit(fields: Record<string, string>): number | undefined {
  const total = splitMoney(fields.signingCashReceived) + splitMoney(fields.deferredDownPayment);
  return Number.isSafeInteger(total) && total > 0 ? total : undefined;
}

// A proposed collection split of signing cash, not an input to the lease calculation.
export function leaseSigningCashSplit(fields: Record<string, string>, targetCents: number | undefined) {
  const active = [fields.signingCashReceived, fields.deferredDownPayment, fields.deferredPaymentCount, fields.deferredPaymentAmount, fields.deferredPaymentFrequency].some(value => value?.trim());
  if (!active) return { active: false as const };
  const fail = (error: string, deferredCents: number | null = null) => ({ active: true as const, error, deferredCents });
  const receivedCents = splitMoney(fields.signingCashReceived);
  if (!Number.isSafeInteger(receivedCents)) return fail("Enter cash received at signing. Use 0 if none was received.");
  const enteredDeferred = fields.deferredDownPayment?.trim() ? splitMoney(fields.deferredDownPayment) : undefined;
  if (enteredDeferred !== undefined && !Number.isSafeInteger(enteredDeferred)) return fail("Enter a valid deferred down payment amount.");
  if (targetCents === undefined || !Number.isSafeInteger(targetCents) || targetCents <= 0) return fail("Enter the deferred down payment here or a positive cash due at signing target above.");
  if (receivedCents > targetCents) return fail("Enter cash received between zero and the signing target.");
  const deferredCents = targetCents - receivedCents;
  if (enteredDeferred !== undefined && enteredDeferred !== deferredCents) return fail("Cash received plus deferred down payment must equal the signing target. Update either amount or the target to match.", deferredCents);
  if (!deferredCents) return { active: true as const, deferredCents, count: 0, regularCents: 0, finalCents: 0, frequency: "" };
  let count: number, regularCents: number;
  if (fields.deferredPaymentMode === "AMOUNT") {
    regularCents = splitMoney(fields.deferredPaymentAmount);
    if (!Number.isSafeInteger(regularCents) || regularCents < 1 || regularCents > deferredCents) return fail("Enter a positive amount per payment no greater than the deferred balance.", deferredCents);
    count = Math.ceil(deferredCents / regularCents);
  } else {
    const countText = (fields.deferredPaymentCount ?? "").trim();
    count = /^\d+$/.test(countText) ? Number(countText) : NaN;
    if (!Number.isSafeInteger(count) || count < 1 || count > deferredCents) return fail("Enter a whole number of payments, or choose Amount per payment to enter a dollar amount.", deferredCents);
    regularCents = Math.floor(deferredCents / count);
  }
  const frequency = fields.deferredPaymentFrequency;
  if (frequency !== "Weekly" && frequency !== "BiWeekly" && frequency !== "Monthly") return fail("Choose how often the deferred payments will be due.", deferredCents);
  return { active: true as const, deferredCents, count, regularCents, finalCents: deferredCents - regularCents * (count - 1), frequency };
}

// Shared conversion for the editable calculator and its saved-deal summary.
export function leaseCalculatorInputFromFields(savedFields: Record<string, string>): LeaseToOwnCalculatorInput {
  const fields: Record<string, string> = { ...DEFAULT_LEASE_CALCULATOR_FIELDS, ...savedFields };
  const money = (key: string) => {
    const normalized = (fields[key] ?? "").trim().replace(/[$,]/g, "");
    return !normalized ? 0 : /^\d+(\.\d{1,2})?$/.test(normalized) ? Math.round(Number(normalized) * 100) : NaN;
  };
  const multiplier = Number((fields.multiplier ?? "").trim());
  const manualTarget = fields.signingPaymentMode === "DOWN_PAYMENT";
  const signingTarget = manualTarget ? money("downPayment") : leaseSigningTargetFromSplit(fields);
  return {
    agreedPriceCents: fields.agreedPrice?.trim() ? money("agreedPrice") : undefined,
    calculationMode: fields.calculationMode === "PAYMENT_AMOUNT" ? "PAYMENT_AMOUNT" : "TERM",
    targetPaymentCents: money("targetPayment"), additionalItemsCents: money("additionalItems"),
    capitalizedCostReductionCents: money("capitalizedCostReduction"), contractLength: Number(fields.contractLength) || 0,
    documentPreparationFeeCents: money("documentPreparationFee"),
    ...(signingTarget !== undefined ? { downPaymentCents: signingTarget } : {}),
    tradeAllowanceCents: money("tradeAllowance"), tradePayoffCents: money("tradePayoff"),
    securityDepositCents: money("securityDeposit"), otherUpfrontChargesCents: money("otherUpfrontCharges"),
    gpsCostCents: money("gpsCost"), multiplierBasisPoints: Number.isFinite(multiplier) ? Math.round(multiplier * 10000) : 10000,
    originationFeeCents: money("originationFee"), otherRoadWorthyCostCents: money("otherRoadWorthyCost"),
    paymentFrequency: fields.paymentFrequency === "Weekly" ? "Weekly" : fields.paymentFrequency === "BiWeekly" ? "BiWeekly" : "Monthly",
    registrationFeeCents: money("registrationFee"), salesTaxRateBasisPoints: Number((fields.salesTaxRate ?? "").replace("%", "")) * 100,
    signingPaymentMode: signingTarget !== undefined ? "DOWN_PAYMENT" : "CAPITALIZED_REDUCTION",
    titleFeeCents: money("titleFee"), warrantyCostCents: money("warrantyCost"), wholesaleCostCents: money("wholesaleCost")
  };
}
