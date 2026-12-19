import { cashCents, cashMoney, cashSaleFacts, cashSaleTotals, cashTitleFeeTotal, MN_TITLE_FEE_SCHEDULE, MN_PLATE_FEE_SCHEDULE, type CashSaleFacts } from "./cash-retail-sale";

export const OUTSIDE_FINANCE_VERSION = "outside-finance/v1";
// MN DVS Buying or Selling a Motor Vehicle and 2026 motor vehicle tax manual.
// Categories are offered, never charged automatically; enter the actual applicable quote.
export const OUTSIDE_GOVERNMENT_FEES = {
  titleFee: "Title / transfer fees", transferTax: "MN transfer tax", filingFee: "DVS title transaction filing fee", technologyFee: "DVS technology surcharge", publicSafetyFee: "Public safety vehicle fee", lienFee: "Lien recording fee", plateFee: "License plate fee (standard pair)", plateTransferFee: "Plate transfer / replacement fee", registrationFee: "Registration / tabs", registrationFilingFee: "Registration renewal filing fee", wheelageTax: "County wheelage tax", electricVehicleSurcharge: "Electric vehicle surcharge", temporaryPermitFee: "Temporary registration / permit fee", expeditedTitleFee: "Expedited title fee", duplicateTitleFee: "Duplicate title fee (base)", otherGovernmentFee: "Other government fees"
} as const;
export const OUTSIDE_DEALER_FEES = { docFee: "Documentation fee", otherFee: "Other dealer fee" } as const;
export const OUTSIDE_DOCUMENTATION_FEE = "300.00";
// Fixed amounts verified 2026-12-19: MN Statutes 168A.29, 168.12 subd. 5,
// 168.33 subd. 7, 168.326 and DVS Buying or Selling a Motor Vehicle.
// Select only applicable charges; actual quoted amounts can override these defaults.
// No default for variable registration, wheelage, EV, permits or plate transfers.
const titleDefault = (id: typeof MN_TITLE_FEE_SCHEDULE[number]["id"]) => MN_TITLE_FEE_SCHEDULE.find(item => item.id === id)!.amount;
export const OUTSIDE_FIXED_FEE_DEFAULTS: Partial<Record<keyof typeof OUTSIDE_GOVERNMENT_FEES | keyof typeof OUTSIDE_DEALER_FEES, string>> = {
  titleFee: titleDefault("title"), transferTax: titleDefault("transfer"), filingFee: titleDefault("filing"), technologyFee: titleDefault("technology"), publicSafetyFee: titleDefault("public-safety"), lienFee: titleDefault("lien"), plateFee: MN_PLATE_FEE_SCHEDULE.find(item => item.id === "plate-double")!.amount,
  registrationFilingFee: "8.00", expeditedTitleFee: "20.00", duplicateTitleFee: "7.25", docFee: OUTSIDE_DOCUMENTATION_FEE
};
export const OUTSIDE_ACCESSORIES = {
  accessories: "Accessories / equipment (combined)", remoteStart: "Remote start", securitySystem: "Alarm / security / GPS equipment", windowTint: "Window tint", wheelsTires: "Wheels / tires", audioElectronics: "Audio / electronics / cameras", towingEquipment: "Trailer hitch / towing equipment", bedAccessories: "Bed liner / cover / truck accessories", floorMats: "Floor mats / interior accessories", exteriorAccessories: "Exterior / running boards / roof rack", otherEquipment: "Other installed equipment"
} as const;
export const OUTSIDE_PROTECTION_PRODUCTS = {
  warrantyPrice: "Extended warranty / service contract", gapPrice: "GAP product", maintenancePlan: "Prepaid maintenance plan", tireWheelProtection: "Tire & wheel protection", dentProtection: "Paintless dent repair / dent protection", paintFabricProtection: "Paint / fabric / ceramic protection", rustProtection: "Rustproofing / undercoating", theftProtection: "Theft protection / VIN etching", keyReplacement: "Key / fob replacement", windshieldProtection: "Windshield / glass protection", roadsideAssistance: "Roadside assistance", creditLife: "Credit life insurance", creditDisability: "Credit disability / unemployment insurance", otherProductPrice: "Other optional product"
} as const;
export const OUTSIDE_OPTIONAL_PRODUCTS = { ...OUTSIDE_ACCESSORIES, ...OUTSIDE_PROTECTION_PRODUCTS };
export const OUTSIDE_FINANCE_CHARGES = {
  ...OUTSIDE_DEALER_FEES, ...OUTSIDE_GOVERNMENT_FEES, ...OUTSIDE_OPTIONAL_PRODUCTS, vehicleTax: "Vehicle sales tax", productTax: "Additional product tax", tradeAllowance: "Trade allowance", rebate: "Rebate / discount"
} as const;
type OutsideChargeKey = keyof typeof OUTSIDE_FINANCE_CHARGES;
const zeroCharges = Object.fromEntries(Object.keys(OUTSIDE_FINANCE_CHARGES).map(key => [key, "0"])) as Record<OutsideChargeKey, string>;
export function outsideChargeDefault(key: OutsideChargeKey): string | undefined {
  return OUTSIDE_FIXED_FEE_DEFAULTS[key as keyof typeof OUTSIDE_FIXED_FEE_DEFAULTS];
}
export function outsideChargeSelectionAmount(key: OutsideChargeKey, checked: boolean): string | undefined {
  return checked ? outsideChargeDefault(key) : "0";
}
export const EMPTY_OUTSIDE_FINANCE_WORKSHEET = {
  ...zeroCharges, docFee: OUTSIDE_DOCUMENTATION_FEE, active: "true", otherFeeLabel: "", otherProductName: "", otherEquipmentName: "", vehicleTax: "", taxBasis: "", tradeVin: ""
};
export type OutsideFinanceWorksheet = typeof EMPTY_OUTSIDE_FINANCE_WORKSHEET;
export function newOutsideFinanceWorksheet(previous: unknown, legacy: boolean): OutsideFinanceWorksheet {
  const result = { ...EMPTY_OUTSIDE_FINANCE_WORKSHEET, docFee: legacy ? "0" : OUTSIDE_DOCUMENTATION_FEE, active: legacy ? "false" : "true" };
  if (!previous || typeof previous !== "object") return result;
  const f = cashSaleFacts(previous);
  let title = f.titleFee; try { title = cashMoney(cashTitleFeeTotal(f)); } catch { /* preserve the entered aggregate for review */ }
  return { ...result, docFee: typeof (previous as Record<string, unknown>).docFee === "string" ? f.docFee : result.docFee, titleFee: title || "0", registrationFee: f.registrationFee || "0", otherFee: f.otherFee || "0", otherFeeLabel: f.otherFeeLabel, accessories: f.accessories, vehicleTax: f.taxOverride, taxBasis: f.taxReason, tradeAllowance: f.tradeAllowance, rebate: f.rebate, tradeVin: f.tradeVin };
}
export function outsideFinanceWorksheet(raw: unknown): OutsideFinanceWorksheet {
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  return Object.fromEntries(Object.keys(EMPTY_OUTSIDE_FINANCE_WORKSHEET).map(key => [key, typeof source[key] === "string" ? source[key].trim().slice(0, 500) : ""])) as OutsideFinanceWorksheet;
}
export function calculateOutsideFinance(salePrice: string, downPayment: string, tradePayoff: string, w: OutsideFinanceWorksheet) {
  const amounts = Object.fromEntries(Object.keys(OUTSIDE_FINANCE_CHARGES).map(key => [key, cashCents(w[key as keyof typeof OUTSIDE_FINANCE_CHARGES])])) as Record<keyof typeof OUTSIDE_FINANCE_CHARGES, number>;
  const sale = cashCents(salePrice), down = cashCents(downPayment), payoff = cashCents(tradePayoff);
  const sum = (catalog: Record<string, string>) => Object.keys(catalog).reduce((total, key) => total + amounts[key as OutsideChargeKey], 0);
  const government = sum(OUTSIDE_GOVERNMENT_FEES);
  const accessories = sum(OUTSIDE_ACCESSORIES), protectionProducts = sum(OUTSIDE_PROTECTION_PRODUCTS);
  const products = accessories + protectionProducts;
  const taxes = amounts.vehicleTax + amounts.productTax;
  const fees = government + amounts.docFee + amounts.otherFee;
  const total = sale + products + fees + taxes - amounts.tradeAllowance - amounts.rebate + payoff;
  return { amounts, sale, down, payoff, government, products, accessories, protectionProducts, taxes, fees, total, funded: total - down };
}
export function outsideFinanceIssue(sale: string, down: string, payoff: string, w: OutsideFinanceWorksheet) {
  try {
    const t = calculateOutsideFinance(sale, down, payoff, w);
    if (!t.sale) return "Enter the agreed vehicle sale price.";
    if (!w.vehicleTax.trim() || !w.productTax.trim() || !w.taxBasis.trim()) return "Enter verified vehicle and product taxes (0 if none) and their basis.";
    if (t.amounts.otherFee && !w.otherFeeLabel.trim()) return "Describe the other dealer fee.";
    if (t.amounts.otherProductPrice && !w.otherProductName.trim()) return "Describe the other optional product.";
    if (t.amounts.otherEquipment && !w.otherEquipmentName.trim()) return "Describe the other installed equipment.";
    if (t.amounts.tradeAllowance && !/^[A-HJ-NPR-Z0-9]{17}$/i.test(w.tradeVin)) return "Enter the trade-in VIN.";
    if (t.payoff && !t.amounts.tradeAllowance) return "Enter the trade allowance before adding its payoff.";
    if (t.amounts.rebate > t.sale) return "Rebate cannot exceed the vehicle sale price.";
    if (t.amounts.tradeAllowance + t.amounts.rebate > t.sale + t.accessories || t.funded < 0) return "Review trade allowance and down payment; they exceed the deal amount.";
    return null;
  } catch (error) { return error instanceof Error ? error.message : "Review the financial amounts."; }
}
export function outsideFinancePaperwork(f: CashSaleFacts, sale: string, down: string, payoff: string, w: OutsideFinanceWorksheet) {
  const t = calculateOutsideFinance(sale, down, payoff, w), a = t.amounts;
  const registrationKeys = ["registrationFee", "registrationFilingFee", "wheelageTax", "electricVehicleSurcharge"] as const;
  const registration = registrationKeys.reduce((total, key) => total + a[key], 0);
  const titleKeys = (Object.keys(OUTSIDE_GOVERNMENT_FEES) as Array<keyof typeof OUTSIDE_GOVERNMENT_FEES>).filter(key => !(registrationKeys as readonly string[]).includes(key));
  const title = titleKeys.reduce((total, key) => total + a[key], 0);
  // The fixed purchase form has one other-cost field; itemized receipt/continuation breaks it down.
  const other = a.otherFee + t.protectionProducts;
  const facts: CashSaleFacts = { ...f, docFee: cashMoney(a.docFee), titleFee: cashMoney(title), titleFeeItems: JSON.stringify(titleKeys.filter(key => a[key] !== 0).map(key => ({ id: key, label: OUTSIDE_FINANCE_CHARGES[key], amount: cashMoney(a[key]) }))), registrationFee: cashMoney(registration), otherFee: cashMoney(other), otherFeeLabel: "Other fees & optional products (see itemization)", accessories: cashMoney(t.accessories), rebate: cashMoney(a.rebate), tradeVin: w.tradeVin.toUpperCase(), tradeAllowance: cashMoney(a.tradeAllowance), tradePayoff: cashMoney(t.payoff), taxOverride: cashMoney(t.taxes), taxReason: w.taxBasis };
  const rows: Array<[string, string]> = [["Agreed vehicle price", cashMoney(t.sale)], ["Taxable vehicle amount", cashMoney(Math.max(0, t.sale + t.accessories - a.rebate - a.tradeAllowance))], ["Motor vehicle sales tax", cashMoney(a.vehicleTax)], ["Motor vehicle trade allowance", cashMoney(a.tradeAllowance)], ["Title, transfer & plate fees (total)", cashMoney(title)], ["Registration tax / tabs", cashMoney(registration)], ...Object.entries(OUTSIDE_FINANCE_CHARGES).filter(([key]) => !["vehicleTax", "tradeAllowance"].includes(key) && a[key as OutsideChargeKey] !== 0).map(([key, label]): [string,string] => [key === "otherFee" && w.otherFeeLabel ? `Other dealer fee: ${w.otherFeeLabel}` : key === "otherProductPrice" && w.otherProductName ? `Other product: ${w.otherProductName}` : key === "otherEquipment" && w.otherEquipmentName ? `Other equipment: ${w.otherEquipmentName}` : titleKeys.includes(key as keyof typeof OUTSIDE_GOVERNMENT_FEES) ? `Title / transfer / plate item: ${label}` : (registrationKeys as readonly string[]).includes(key) ? `Registration item: ${label}` : label, cashMoney(a[key as OutsideChargeKey])]), ["Trade payoff", cashMoney(t.payoff)], ["Tax basis / override reason", w.taxBasis], ["Total sale obligation", cashMoney(t.total)], ["Agreed down payment (not receipt)", cashMoney(t.down)], ["Expected outside funding", cashMoney(t.funded)]];
  return { facts, pricing: cashSaleTotals(sale, facts), rows, funded: cashMoney(t.funded) };
}
