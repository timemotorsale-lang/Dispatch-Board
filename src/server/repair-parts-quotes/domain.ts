import type { CompactPartsEntryProgress } from "@/lib/compact-parts-entry";

export class PartsQuoteError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/** The quote's durable need link is independent of checkout progress. Older
 * quotes stored a bare compact-entry checkpoint; continue to resume those. */
export type QuoteCorrection = { status: "WITHDRAWN" | "SUPERSEDED"; reason: string; actorUserId: string; occurredAt: string; replacementQuoteId: string | null };
export type QuoteCheckoutMetadata = { demandId: string | null; progress: CompactPartsEntryProgress | null; correction?: QuoteCorrection; supersedesQuoteId?: string };

export function readQuoteDemandId(raw: unknown): string | null {
  if (raw == null || raw === "") return null;
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(raw)) throw new PartsQuoteError("Select a valid saved part need.");
  return raw;
}

export function readQuoteCheckoutMetadata(raw: unknown): QuoteCheckoutMetadata {
  if (raw == null) return { demandId: null, progress: null };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new PartsQuoteError("Saved quote checkout information is invalid. Review this quote before continuing.", 409);
  const record = raw as Record<string, unknown>;
  if (record.version === 2) {
    const demandId = readQuoteDemandId(record.demandId);
    const progress = record.progress as CompactPartsEntryProgress | null;
    if (progress && progress.input?.demandId !== (demandId ?? undefined)) throw new PartsQuoteError("Saved quote need information is invalid. Review this quote before continuing.", 409);
    const correction = record.correction as QuoteCorrection | undefined;
    if (correction && !["WITHDRAWN", "SUPERSEDED"].includes(correction.status)) throw new PartsQuoteError("Saved quote correction information is invalid.", 409);
    return { demandId, progress, ...(correction ? { correction } : {}), ...(typeof record.supersedesQuoteId === "string" ? { supersedesQuoteId: record.supersedesQuoteId } : {}) };
  }
  if (record.version === 1) {
    const demandId = readQuoteDemandId(record.demandId);
    const progress = record.progress as CompactPartsEntryProgress | null;
    if (!demandId || (progress && progress.input?.demandId !== demandId)) throw new PartsQuoteError("Saved quote need information is invalid. Review this quote before continuing.", 409);
    return { demandId, progress };
  }
  if (record.input && record.submissionId && record.steps) return { demandId: null, progress: raw as CompactPartsEntryProgress };
  throw new PartsQuoteError("Saved quote checkout information is invalid. Review this quote before continuing.", 409);
}

export function writeQuoteCheckoutMetadata(demandId: string | null, progress: CompactPartsEntryProgress | null, metadata?: QuoteCheckoutMetadata) {
  if (metadata?.correction || metadata?.supersedesQuoteId) return { version: 2, demandId, progress, ...(metadata.correction ? { correction: metadata.correction } : {}), ...(metadata.supersedesQuoteId ? { supersedesQuoteId: metadata.supersedesQuoteId } : {}) };
  return demandId ? { version: 1, demandId, progress } : progress;
}

export function readCorrectionReason(raw: unknown) {
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (!reason || reason.length > 500) throw new PartsQuoteError("Enter a correction reason (1–500 characters).");
  return reason;
}
export function readCorrectionKey(raw: unknown) {
  const key = typeof raw === "string" ? raw.trim() : "";
  if (!key || key.length > 200) throw new PartsQuoteError("A valid correction request key is required.");
  return key;
}

export function validateQuoteNeed(need: { status: string; quantityRemaining: number; part: string; partStatus: string } | null, quote: { part: string; quantity: number }) {
  if (!need || !["OPEN", "PARTIALLY_RESERVED"].includes(need.status) || need.partStatus !== "ACTIVE" || need.quantityRemaining < 1) throw new PartsQuoteError("This saved part need is no longer available for sourcing. Refresh the list.", 409);
  if (quote.part !== need.part.trim()) throw new PartsQuoteError("The quote must describe the selected saved part need. Refresh and select that need.", 409);
  if (quote.quantity !== need.quantityRemaining) throw new PartsQuoteError("The quote quantity must match the remaining quantity of the selected need.", 409);
}

export function readPartsQuote(raw: Record<string, unknown>) {
  function field(name: string, label: string, max: number, required = false) {
    const value = raw[name] == null ? "" : typeof raw[name] === "string" ? raw[name].trim() : null;
    if (value === null || value.length > max || (required && !value)) {
      throw new PartsQuoteError(`Enter ${label} (${required ? "1–" : "up to "}${max} characters).`);
    }
    return value;
  }
  const id = field("id", "a quote ID", 36, true);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new PartsQuoteError("Invalid quote ID.");
  const qty = field("quantity", "a whole quantity", 5, true);
  const price = field("price", "a unit price", 11, true);
  if (!/^[1-9]\d{0,4}$/.test(qty)) throw new PartsQuoteError("Enter a whole quantity of at least 1.");
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(price)) throw new PartsQuoteError("Enter a price in dollars with up to two decimal places.");
  const [dollars, cents = ""] = price.split(".");
  const unitPriceCents = Number(dollars) * 100 + Number(cents.padEnd(2, "0"));
  const quantity = Number(qty);
  if (quantity * unitPriceCents > 2147483647) throw new PartsQuoteError("This quote total exceeds the supported amount.");
  const supplierLink = field("supplierLink", "a supplier website or quote link", 500);
  if (supplierLink) {
    let url: URL;
    try { url = new URL(supplierLink); } catch { throw new PartsQuoteError("Enter a full supplier link starting with https:// or http://."); }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new PartsQuoteError("Enter a public supplier link starting with https:// or http://.");
  }
  return {
    id, part: field("part", "a part name", 200, true), partNumber: field("partNumber", "a part number", 100).toUpperCase() || null,
    supplier: field("supplier", "a supplier name", 160, true), supplierPhone: field("supplierPhone", "a phone number", 60) || null,
    supplierContact: field("supplierContact", "a contact name or email", 160) || null, supplierLink: supplierLink || null,
    quantity, unitPriceCents, reference: field("reference", "quote notes", 500) || null,
  };
}

export function readQuotePurchaseDate(raw: unknown, now = new Date()) {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new PartsQuoteError("Enter the date the part was ordered.");
  const date = new Date(`${raw}T00:00:00.000Z`);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== raw || date > now) throw new PartsQuoteError("Enter a valid order date no later than today.");
  return date.toISOString();
}

export function quotePurchaseState(orderStatus: string | undefined, inProgress: boolean) {
  if (orderStatus === "CANCELLED") return "Cancelled";
  if (orderStatus === "DRAFT") return "Awaiting approval";
  if (orderStatus) return "Purchase recorded";
  return inProgress ? "Checkout unfinished" : "Not ordered";
}

// Purchase Operations normalizes order references to uppercase on save.
export const quotePurchaseNumber = (id: string) => `ENTRY-${id.toUpperCase()}`;
