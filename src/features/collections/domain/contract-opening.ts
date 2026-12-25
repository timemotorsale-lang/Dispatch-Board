import { buildSchedule, DEFAULT_ALLOCATION_ORDER, type AllocationStep, type ContractTerms, type Frequency, type Installment, type WeekendRule } from "./ledger";
import { parseBusinessDate, parseMoneyToCents } from "./money-dates";

export type OpeningIdentity = { customerId: string; customerName: string; vehicleId: string; vin: string | null; stockNumber: string | null; vehicleLabel: string };
export type OpeningTerms = ContractTerms & { cashPriceCents: number; downPaymentCents: number; feesCents: number; documented: { amountFinanced: boolean; cashPrice: boolean; downPayment: boolean; fees: boolean; sideNote: boolean } };
export type OpeningSchedule = { terms: OpeningTerms; installments: Installment[]; policy: { weekendRule: WeekendRule; holidays: string[]; allocationOrder: AllocationStep[] } };
const frequencies: Frequency[] = ["WEEKLY", "BIWEEKLY", "SEMIMONTHLY", "MONTHLY"];
const MAX_CENTS = 2_000_000_000;

export function openingText(value: unknown, label: string, min: number, max: number) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min || text.length > max) throw new Error(`Enter ${label} (${min}-${max} characters).`);
  return text;
}

export function contractReference(value: unknown) {
  return openingText(value, "the signed agreement reference", 2, 100);
}
export function contractReferenceKey(value: string) {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim().toUpperCase();
}

/** Never silently derive signed totals or round excess decimal precision. */
function money(value: unknown, label: string, required = true) {
  if ((value === undefined || value === null || value === "") && !required) return 0;
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(text)) throw new Error(`Enter ${label} in dollars with at most two decimal places.`);
  const cents = parseMoneyToCents(text);
  if (cents == null || !Number.isSafeInteger(cents) || cents > MAX_CENTS || (required && cents <= 0)) throw new Error(`Enter a valid ${label}.`);
  return cents;
}

export function prepareOpeningSchedule(input: Record<string, unknown>, today: string, policy: { weekendRule: WeekendRule; holidays: string[]; allocationOrder?: AllocationStep[] }): OpeningSchedule {
  if (input.calcMethod !== "FIXED_PAYMENT" && input.calcMethod !== "SIMPLE_INTEREST") throw new Error("Choose the calculation method written in the signed agreement.");
  const frequency = frequencies.find(f => f === input.frequency);
  if (!frequency) throw new Error("Choose the signed payment frequency.");
  const contractDate = typeof input.contractDate === "string" ? parseBusinessDate(input.contractDate) : null;
  const firstDueDate = typeof input.firstDueDate === "string" ? parseBusinessDate(input.firstDueDate) : null;
  if (!contractDate || contractDate < "1900-01-01" || contractDate > today) throw new Error("Enter an actual signed contract date, not a future date.");
  if (!firstDueDate || firstDueDate < contractDate) throw new Error("First due date cannot be before the contract date.");
  const countText = typeof input.numberOfPayments === "string" ? input.numberOfPayments : "";
  const numberOfPayments = Number(countText);
  if (!/^\d{1,4}$/.test(countText) || numberOfPayments < 1 || numberOfPayments > 1040) throw new Error("Enter the signed number of payments (1-1040).");
  const paymentAmountCents = money(input.paymentAmount, "the regular signed payment");
  const simple = input.calcMethod === "SIMPLE_INTEREST";
  const amountFinancedCents = money(input.amountFinanced, "amount financed", simple);
  let aprBasisPoints: number | null = null;
  if (simple) {
    const apr = typeof input.apr === "string" ? input.apr.trim() : "";
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(apr) || Number(apr) > 100) throw new Error("Enter the signed APR (0-100%, at most two decimal places).");
    aprBasisPoints = Math.round(Number(apr) * 100);
  }
  let terms: OpeningTerms = {
    calcMethod: input.calcMethod, frequency, contractDate, firstDueDate, numberOfPayments, paymentAmountCents,
    totalOfPaymentsCents: simple ? 0 : money(input.totalOfPayments, "the signed total of payments"), amountFinancedCents, aprBasisPoints,
    sideNoteCents: money(input.sideNote, "signed side-note amount", false), feesCents: money(input.fees, "signed fees", false),
    cashPriceCents: money(input.cashPrice, "signed cash price", false), downPaymentCents: money(input.downPayment, "signed down payment", false),
    documented: { amountFinanced: Boolean(input.amountFinanced), cashPrice: Boolean(input.cashPrice), downPayment: Boolean(input.downPayment), fees: Boolean(input.fees), sideNote: Boolean(input.sideNote) }
  };
  const installments = buildSchedule(terms, policy);
  const total = installments.reduce((sum, item) => sum + item.amountCents, 0);
  if (!Number.isSafeInteger(total) || total > MAX_CENTS || installments.some((item, i) => !Number.isSafeInteger(item.amountCents) || item.amountCents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(item.dueDate) || parseBusinessDate(item.dueDate) !== item.dueDate || item.dueDate < contractDate || (i > 0 && item.dueDate <= installments[i - 1].dueDate))) throw new Error("The signed terms do not produce a supported payment schedule. Review the agreement and due-date policy.");
  if (simple && installments.some(i => i.principalCents === undefined || i.interestCents === undefined || i.principalCents <= 0 || i.amountCents !== i.principalCents + i.interestCents)) throw new Error("This agreement cannot be safely represented by the current simple-interest schedule (including negative amortization or early payoff). Review it before opening.");
  if (simple) terms = { ...terms, totalOfPaymentsCents: total }; // explicitly estimated total, not the signed disclosure
  return { terms, installments, policy: { weekendRule: policy.weekendRule, holidays: [...policy.holidays].sort(), allocationOrder: [...(policy.allocationOrder ?? DEFAULT_ALLOCATION_ORDER)] } };
}

export type StandaloneEntryInput = { type: "PAYMENT" | "RETURNED_PAYMENT"; amountCents: number; effectiveDate: string; reference: string; evidence: string; reversesTransactionId: string | null };
export type StandaloneEntry = StandaloneEntryInput & { id: string; postedAt: string };

/** Amount/date come from documentary evidence, not a payment capture. A return must cancel one whole recorded payment. */
export function prepareStandaloneEntry(input: Record<string, unknown>, contractDate: string, today: string, existing: StandaloneEntry[]): StandaloneEntryInput {
  const type = input.action === "PAYMENT" ? "PAYMENT" : input.action === "RETURN" ? "RETURNED_PAYMENT" : null;
  if (!type) throw new Error("Unsupported shadow entry.");
  const effectiveDate = typeof input.effectiveDate === "string" ? parseBusinessDate(input.effectiveDate) : null;
  if (!effectiveDate || effectiveDate < contractDate || effectiveDate > today) throw new Error("Enter the actual evidence date between the signed contract date and today.");
  const reference = openingText(input.reference, "the source transaction reference", 2, 100);
  const evidence = openingText(input.evidence, "the payment or return evidence location", 5, 500);
  if (type === "PAYMENT") return { type, amountCents: money(input.amount, "the observed payment amount"), effectiveDate, reference, evidence, reversesTransactionId: null };
  const target = existing.find(e => e.id === input.targetId && e.type === "PAYMENT");
  if (!target || effectiveDate < target.effectiveDate) throw new Error("Choose one recorded payment and use a return date on or after that payment.");
  return { type, amountCents: target.amountCents, effectiveDate, reference, evidence, reversesTransactionId: target.id };
}

export type ImportedHistoryEntry = { id: string; type: string; amountCents: number; effectiveDate: string; referenceNumber: string | null; source: string; idempotencyKey: string | null; reversesTransactionId: string | null };
/** Only exact imported history evidence counts; manual, inferred, ambiguous and incompatible reversals are rejected. */
export function matchStandaloneHistory(standalone: StandaloneEntry[], imported: ImportedHistoryEntry[]) {
  const mapping: Record<string, string> = {};
  if (standalone.length && imported.some(i => i.type === "OPENING_BALANCE" || i.idempotencyKey?.startsWith("shadow:"))) return null;
  const ordered = [...standalone].sort((a, b) => Number(a.type !== "PAYMENT") - Number(b.type !== "PAYMENT"));
  for (const entry of ordered) {
    const byReference = imported.filter(i => i.type === entry.type && i.referenceNumber !== null && contractReferenceKey(i.referenceNumber) === contractReferenceKey(entry.reference));
    const match = byReference[0];
    if (byReference.length !== 1 || !match || match.referenceNumber !== entry.reference || match.source !== "IMPORT" || !match.idempotencyKey?.startsWith("hist:") || match.amountCents !== entry.amountCents || match.effectiveDate !== entry.effectiveDate || Object.values(mapping).includes(match.id)) return null;
    if (entry.reversesTransactionId ? match.reversesTransactionId !== mapping[entry.reversesTransactionId] : match.reversesTransactionId !== null) return null;
    mapping[entry.id] = match.id;
  }
  return mapping;
}
