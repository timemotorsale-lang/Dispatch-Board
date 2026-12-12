export const MAX_REPAIR_INVOICE_LINES = 30;
export const repairPartsInvoiceEndpoint = (repairOrderId: string) => `/api/repair-orders/${encodeURIComponent(repairOrderId)}/parts-invoice`;
export const repairInvoiceIdentityText = (value: string) => value.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");

export type InvoiceRow = { partNumber: string; description: string; quantity: string; unitCost: string; amount: string };
export type InvoiceReview = {
  evidenceId: string; vendor: string; reference: string; purchaseOrder: string; date: string;
  subtotal: string; tax: string; total: string; lines: InvoiceRow[]; confirmed: boolean; varianceConfirmed?: boolean;
};

export function invoiceCents(value: string) {
  const clean = value.trim().replace(/^\$\s*/, "");
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(clean)) return null;
  const [dollars, cents = ""] = clean.replaceAll(",", "").split(".");
  const result = Number(dollars) * 100 + Number(cents.padEnd(2, "0"));
  return Number.isSafeInteger(result) && result <= 2147483647 ? result : null;
}

export function invoiceLineAmount(quantity: string, unitCost: string) {
  const cents = invoiceCents(unitCost);
  if (!/^\d{1,5}$/.test(quantity.trim()) || Number(quantity) < 1 || cents === null) return null;
  const amount = Number(quantity) * cents;
  return amount <= 2147483647 ? amount : null;
}

export const invoiceDollars = (cents: number) => (cents / 100).toFixed(2);

function object(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The invoice review is missing.");
  return value as Record<string, unknown>;
}

function field(raw: Record<string, unknown>, key: string, label: string, max: number, required = false) {
  const value = raw[key];
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) throw new Error(`Check ${label}.`);
  return value.trim();
}

export function readRepairInvoiceReview(value: unknown, today = new Date().toISOString().slice(0, 10)) {
  const raw = object(value);
  if (raw.confirmed !== true) throw new Error("Confirm you checked the original invoice.");
  const evidenceId = field(raw, "evidenceId", "the attached original", 100, true);
  const vendor = field(raw, "vendor", "the vendor name", 160, true);
  const reference = field(raw, "reference", "the invoice number", 100);
  const purchaseOrder = field(raw, "purchaseOrder", "the purchase order number", 100);
  const date = field(raw, "date", "the invoice date", 10, true);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date < "1900-01-01" || date > today) throw new Error("Enter the invoice date as printed. It cannot be in the future.");
  if (!repairInvoiceIdentityText(vendor) || (reference && !repairInvoiceIdentityText(reference))) throw new Error("Check the vendor and invoice number.");
  if (!Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > MAX_REPAIR_INVOICE_LINES) throw new Error(`Review 1–${MAX_REPAIR_INVOICE_LINES} part lines before saving.`);
  const seen = new Set<string>();
  const lines = raw.lines.map((entry, index) => {
    const row = object(entry);
    const label = `row ${index + 1}`;
    const partNumber = field(row, "partNumber", `${label}'s part number`, 100, true).toUpperCase();
    const description = field(row, "description", `${label}'s description`, 200, true);
    const quantity = field(row, "quantity", `${label}'s quantity`, 20, true);
    const unitCost = field(row, "unitCost", `${label}'s unit cost`, 24, true);
    const amount = field(row, "amount", `${label}'s line amount`, 24);
    const amountCents = invoiceLineAmount(quantity, unitCost);
    if (amountCents === null || (amount && invoiceCents(amount) !== amountCents)) throw new Error(`Check ${label}. Use a positive whole quantity and make sure quantity × unit cost matches the printed line amount.`);
    if (partNumber && seen.has(partNumber)) throw new Error(`Part ${partNumber} appears twice. Combine identical lines only if their unit prices match, or reconcile them in Parts Operations.`);
    if (partNumber) seen.add(partNumber);
    return { partNumber, description, quantity: Number(quantity), unitCostCents: invoiceCents(unitCost)!, amountCents };
  });
  const getMoney = (key: "subtotal" | "tax" | "total") => {
    const value = field(raw, key, key, 24);
    if (!value) return null;
    const cents = invoiceCents(value);
    if (cents === null) throw new Error(`Check the printed ${key}. Negative values or credits aren’t imported here.`);
    return cents;
  };
  const subtotalCents = getMoney("subtotal"), taxCents = getMoney("tax"), invoiceTotalCents = getMoney("total");
  const partsTotalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  if (partsTotalCents > 2147483647) throw new Error("The parts total is outside the supported range.");
  if ((invoiceTotalCents !== null && (invoiceTotalCents < partsTotalCents || (subtotalCents !== null && invoiceTotalCents < subtotalCents + (taxCents ?? 0)))) ||
      (subtotalCents !== null && subtotalCents < partsTotalCents)) {
    throw new Error("The printed figures are below the reviewed parts or subtotal plus tax. Check for discounts, credits or a reading error before saving.");
  }
  const hasVariance = (subtotalCents !== null && subtotalCents > partsTotalCents) ||
    (invoiceTotalCents !== null && invoiceTotalCents > (subtotalCents ?? partsTotalCents) + (taxCents ?? 0));
  if (hasVariance && raw.varianceConfirmed !== true) throw new Error("Confirm the difference is for tax, fees or other charges you intentionally excluded. Check that no part lines were missed.");
  return { evidenceId, vendor, reference, purchaseOrder, date, lines, subtotalCents, taxCents, invoiceTotalCents, partsTotalCents, hasVariance };
}
