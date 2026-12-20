import { nameKey } from "../import/preview";

export type RetailIdentity = { customerId: string; customerName: string; vehicleId: string; vin: string | null; stockNumber: string | null };
export type ImportedIdentity = { customerId: string | null; vehicleId: string | null; buyerNameRaw: string; vin: string | null; stockNumberRaw: string | null; lastImportRunId: string | null; missingFromImportAt: Date | null; closedStatus: string | null; archivedAt: Date | null };

const stock = (value: string | null) => (value ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
const fullVin = (value: string | null) => /^[A-HJ-NPR-Z0-9]{17}$/.test((value ?? "").trim().toUpperCase()) ? value!.trim().toUpperCase() : "";

/** Discovery never grants a link. Require buyer and vehicle evidence, reject any conflicting recorded identity. */
export function evaluateRetailMatch(retail: RetailIdentity, account: ImportedIdentity) {
  const vinA = fullVin(account.vin), vinR = fullVin(retail.vin);
  const stockA = stock(account.stockNumberRaw), stockR = stock(retail.stockNumber);
  const buyerA = nameKey(account.buyerNameRaw), buyerR = nameKey(retail.customerName);
  const buyerMatches = account.customerId === retail.customerId || Boolean(buyerA && buyerA === buyerR);
  const vehicleMatches = account.vehicleId === retail.vehicleId || Boolean(vinA && vinA === vinR) || Boolean(stockA && stockA === stockR);
  const blocked = account.archivedAt || account.closedStatus ? "This account is closed or archived."
    : !account.lastImportRunId || account.missingFromImportAt ? "Confirm a current DealerCenter import first."
    : account.customerId && account.customerId !== retail.customerId ? "This account is linked to a different customer."
    : account.vehicleId && account.vehicleId !== retail.vehicleId ? "This account is linked to a different vehicle."
    : vinA && vinR && vinA !== vinR ? "The full VINs do not match."
    : stockA && stockR && stockA !== stockR ? "The stock numbers do not match."
    : !buyerMatches ? "Buyer identity is not corroborated."
    : !vehicleMatches ? "Vehicle identity is not corroborated. A name or deal number alone cannot confirm a link."
    : null;
  const evidence = [account.customerId === retail.customerId ? "Linked customer" : buyerA && buyerA === buyerR ? "Buyer name" : null,
    account.vehicleId === retail.vehicleId ? "Linked vehicle" : null,
    vinA && vinA === vinR ? "VIN" : null, stockA && stockA === stockR ? "Stock number" : null].filter(Boolean).join(" + ");
  return { eligible: !blocked, blocked, evidence };
}
