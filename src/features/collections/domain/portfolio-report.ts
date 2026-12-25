import { contractReferenceKey, type OpeningSchedule, type OpeningTerms, type StandaloneEntry } from "./contract-opening";
import { replayLedger, type Installment } from "./ledger";
import { parseBusinessDate } from "./money-dates";

export const PORTFOLIO_FILTERS = ["latest", "standalone", "prior", "exceptions"] as const;
export type PortfolioFilter = typeof PORTFOLIO_FILTERS[number];
type Source = Exclude<PortfolioFilter, "exceptions">;
type Identity = { vehicleId: string | null; vin: string | null; stockNumber: string | null; canonicalVin?: string | null; canonicalStock?: string | null };
type Projection = { balanceCents: number | null; dueCents: number | null; date: string | null; issue: string | null };
type BaseRow = Identity & { id: string; customer: string; vehicle: string | null; reference: string; accountType: string; customerId: string | null };
export type ImportedPortfolioRow = BaseRow & { runId: string | null; missing: boolean; projection: Projection };
export type StandalonePortfolioRow = BaseRow & { status: string; attachedAccountId: string | null; projection: Projection };
export type PortfolioRow = BaseRow & Projection & { source: Source; overlaps: string[] };
export type PortfolioTotals = { count: number; known: number; balanceCents: number | null; dueCents: number | null; exceptions: number };

function identityKeys(row: Identity): string[] {
  const norm = (value: string | null | undefined) => value?.trim().toUpperCase() || null;
  return [...new Set([row.vehicleId && `vehicle:${row.vehicleId}`, norm(row.vin) && `vin:${norm(row.vin)}`, norm(row.stockNumber) && `stock:${norm(row.stockNumber)}`, norm(row.canonicalVin) && `vin:${norm(row.canonicalVin)}`, norm(row.canonicalStock) && `stock:${norm(row.canonicalStock)}`].filter((v): v is string => Boolean(v)))];
}
function summarize(rows: PortfolioRow[]): PortfolioTotals {
  const known = rows.filter(row => row.balanceCents !== null && row.dueCents !== null);
  const balance = known.reduce((sum, row) => sum + row.balanceCents!, 0);
  const due = known.reduce((sum, row) => sum + row.dueCents!, 0);
  const valid = Number.isSafeInteger(balance) && Number.isSafeInteger(due);
  return { count: rows.length, known: known.length, balanceCents: valid && (known.length || !rows.length) ? balance : null, dueCents: valid && (known.length || !rows.length) ? due : null, exceptions: rows.filter(row => row.issue || row.overlaps.length).length };
}

/** One operational view, never a combined financial total. Cross-source collisions are evidence to review, not an identity match. */
export function buildPortfolio(imported: ImportedPortfolioRow[], openings: StandalonePortfolioRow[], latestRunId: string | null, filter: PortfolioFilter, requestedPage: number, search: string) {
  const open = openings.filter(row => row.status === "OPEN" && !row.attachedAccountId);
  const row = (item: ImportedPortfolioRow | StandalonePortfolioRow, source: Source): PortfolioRow => ({ id: item.id, customer: item.customer, vehicle: item.vehicle, customerId: item.customerId, vehicleId: item.vehicleId, vin: item.vin, stockNumber: item.stockNumber, canonicalVin: item.canonicalVin, canonicalStock: item.canonicalStock, reference: item.reference, accountType: item.accountType, ...item.projection, source, overlaps: [] });
  const importedRows = imported.map(item => row(item, latestRunId && item.runId === latestRunId && !item.missing ? "latest" : "prior"));
  const standaloneRows = open.map(item => row(item, "standalone"));
  const keyMap = new Map<string, PortfolioRow[]>();
  for (const item of importedRows) {
    for (const key of identityKeys(item)) { const current = keyMap.get(key) ?? []; current.push(item); keyMap.set(key, current); }
  }
  for (const item of standaloneRows) {
    const matches = new Set(identityKeys(item).flatMap(key => keyMap.get(key) ?? []));
    for (const match of matches) { item.overlaps.push(match.id); match.overlaps.push(item.id); }
  }
  const rows = [...importedRows, ...standaloneRows].sort((a, b) => a.customer.localeCompare(b.customer) || a.source.localeCompare(b.source) || a.id.localeCompare(b.id));
  const totals = { latest: summarize(rows.filter(r => r.source === "latest")), prior: summarize(rows.filter(r => r.source === "prior")), standalone: summarize(standaloneRows) };
  const exceptions = rows.filter(r => r.issue || r.overlaps.length).length;
  const q = search.trim().slice(0, 120).toLowerCase();
  const filtered = rows.filter(r => (filter === "exceptions" ? r.issue || r.overlaps.length : r.source === filter) && (!q || [r.customer, r.vehicle, r.reference, r.stockNumber, r.vin, r.canonicalStock, r.canonicalVin].some(v => v?.toLowerCase().includes(q))));
  const pages = Math.max(1, Math.ceil(filtered.length / 50));
  const page = Math.max(1, Math.min(pages, Number.isSafeInteger(requestedPage) ? requestedPage : 1));
  return { totals, exceptions, rows: filtered.slice((page - 1) * 50, page * 50), filtered: filtered.length, pages, page, search: q };
}

/** Call only after the original signed agreement has passed the stored confirmation check. */
export function standalonePortfolioProjection(signed: { terms: OpeningTerms; installments: Installment[]; policy: OpeningSchedule["policy"] }, entries: StandaloneEntry[], asOf: string): Projection {
  const invalid = (issue: string): Projection => ({ balanceCents: null, dueCents: null, date: asOf, issue });
  try {
    if (signed.terms.contractDate > asOf || parseBusinessDate(signed.terms.contractDate) !== signed.terms.contractDate) return invalid("Contract date needs review.");
    const byId = new Map(entries.map(e => [e.id, e]));
    const reversed = new Set<string>(), references = new Set<string>();
    if (byId.size !== entries.length) return invalid("Duplicate payment evidence.");
    for (const entry of entries) {
      if (typeof entry.reference !== "string" || typeof entry.evidence !== "string" || entry.reference.trim().length < 2 || entry.evidence.trim().length < 5 || !Number.isFinite(Date.parse(entry.postedAt))) return invalid("Payment evidence needs review.");
      const key = `${entry.type}:${contractReferenceKey(entry.reference)}`;
      if (references.has(key)) return invalid("Duplicate payment reference.");
      references.add(key);
      if (!Number.isSafeInteger(entry.amountCents) || entry.amountCents <= 0 || parseBusinessDate(entry.effectiveDate) !== entry.effectiveDate ||
        entry.effectiveDate < signed.terms.contractDate || entry.effectiveDate > asOf) return invalid("Payment evidence needs review.");
      if (entry.type === "PAYMENT" && !entry.reversesTransactionId) continue;
      if (entry.type !== "RETURNED_PAYMENT" || !entry.reversesTransactionId) return invalid("Unsupported shadow ledger entry.");
      const target = byId.get(entry.reversesTransactionId);
      if (!target || target.type !== "PAYMENT" || target.amountCents !== entry.amountCents || target.effectiveDate > entry.effectiveDate || reversed.has(target.id)) return invalid("Payment return needs review.");
      reversed.add(target.id);
    }
    const state = replayLedger(signed.terms, signed.installments, entries, asOf, signed.policy.allocationOrder);
    if (!Number.isSafeInteger(state.totalBalanceCents) || !Number.isSafeInteger(state.amountDueCents) || state.warnings.length || state.unappliedCents) return invalid("Shadow ledger needs review.");
    return { balanceCents: state.totalBalanceCents, dueCents: state.amountDueCents, date: asOf, issue: null };
  } catch {
    return invalid("Stored signed agreement or ledger needs review.");
  }
}



