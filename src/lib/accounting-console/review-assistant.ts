import { linkedTransferRows, possiblePayoutRows, processorPayoutRows } from "./internal-transfers";
import { allocationSuggestion, closeForDate, suggestedMatches } from "./reconcile";
import type { AccountingRow, AccountingState } from "./types";

export type ReviewTask = "match" | "allocation";
export type ReviewMode = "rules" | "ai" | "fallback";
export type ReviewCandidate = {
  id: string; label: string; reasons: string[];
  signals: { overlap: number; days: number; frequency: number; explicitRule: boolean; processorRows: number };
  match?: { bankIds: string[]; bookIds: string[]; processorIds: string[] };
  allocation?: { account: string; pathway?: string };
};
export type ReviewResult = { candidates: ReviewCandidate[]; mode: ReviewMode; reviewId: string | null; notice?: string; revision: number };

export function evidenceOverlap(left: string, right: string) {
  const tokens = (text: string) => new Set((text.toLowerCase().match(/[a-z]{3,}/g) ?? [])
    .filter(word => !["payment", "online", "purchase", "deposit", "transaction", "debit", "credit", "card", "transfer", "checking", "withdrawal", "pos", "ach", "the"].includes(word)));
  const a = tokens(left), b = tokens(right);
  return Math.min(8, [...a].filter(word => b.has(word)).length);
}
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
const signals = { overlap: 0, days: 0, frequency: 0, explicitRule: false, processorRows: 0 };

export function matchReview(state: AccountingState, rowId: string, bankId: string, waveId: string): ReviewCandidate[] {
  const bank = state.batches.find(b => b.id === bankId && b.kind === "BANK");
  const wave = state.batches.find(b => b.id === waveId && b.kind === "WAVE");
  if (!bank || !wave || bank.accountId !== wave.accountId || bank.from !== wave.from || bank.to !== wave.to ||
    state.closes.some(c => c.accountId === bank.accountId && c.status === "CLOSED" && c.from <= bank.to && c.to >= bank.from)) return [];
  const used = new Set(state.matches.flatMap(item => [...item.bankIds, ...item.bookIds, ...item.processorIds]));
  const available = (row: AccountingRow) => row.accountId === bank.accountId && row.status === "POSTED" && !used.has(row.id) && !closeForDate(state, row.accountId, row.date);
  const source = state.rows.find(row => row.id === rowId && row.kind === "BANK" && row.batchIds.includes(bank.id) && available(row));
  if (!source || !source.cents) return [];
  const books = state.rows.filter(row => row.kind === "WAVE" && row.batchIds.includes(wave.id) && !row.timing && available(row));
  const bookById = new Map(books.map(row => [row.id, row]));
  const isTransfer = linkedTransferRows(state).has(source.id);
  const checkPayout = !isTransfer && possiblePayoutRows(state).has(source.id);
  const group = suggestedMatches(state, bank.accountId).find(candidate => candidate.bankIds.includes(source.id) &&
    candidate.processorIds.length > 0 && candidate.bookIds.every(id => bookById.has(id)));
  const direct = books.filter(row => row.cents === source.cents && daysBetween(row.date, source.date) <= 3)
    .map(row => {
      const days = daysBetween(row.date, source.date), overlap = evidenceOverlap(source.description, row.description);
      return { id: row.id, label: row.date + " · " + row.description, reasons: [
        "Same signed amount", days === 0 ? "Same date" : days + (days === 1 ? " day apart" : " days apart"),
        ...(overlap ? ["Descriptions share wording"] : []), ...(isTransfer ? ["Bank entry is already linked as an internal transfer"] : []),
        ...(checkPayout ? ["Check the processor lane for payout evidence before saving a net-only match"] : []),
      ], signals: { ...signals, days, overlap }, match: { bankIds: [source.id], bookIds: [row.id], processorIds: [] } };
    }).sort((a, b) => b.signals.overlap - a.signals.overlap || a.signals.days - b.signals.days || a.id.localeCompare(b.id));
  if (group) {
    const processor = new Set(group.processorIds);
    const periodRows = state.rows.filter(row => processor.has(row.id));
    if (periodRows.length === processor.size && periodRows.every(row => available(row) &&
      Math.min(Date.parse(row.date) - Date.parse(bank.from), Date.parse(bank.to) - Date.parse(row.date)) >= -5 * 86400000)) {
      const payout = { id: "payout:" + group.processorIds[0], label: "Processor payout · " + group.bookIds.map(id => bookById.get(id)?.description).join(" / "),
        reasons: [group.reason], signals: { ...signals, processorRows: group.processorIds.length },
        match: { bankIds: group.bankIds, bookIds: group.bookIds, processorIds: group.processorIds } };
      return [payout, ...direct.filter(item => group.bookIds.length !== 1 || item.id !== group.bookIds[0])].slice(0, 6);
    }
  }
  return direct.slice(0, 6);
}

export function allocationReview(state: AccountingState, rowId: string): { candidates: ReviewCandidate[]; notice?: string } {
  const source = state.rows.find(row => row.id === rowId && row.kind === "BANK" && row.status === "POSTED");
  if (!source || !source.cents || closeForDate(state, source.accountId, source.date) ||
    state.allocations.some(a => a.rowId === source.id && a.status !== "DRAFT") || state.matches.some(m => m.bankIds.includes(source.id))) return { candidates: [] };
  if (/\b(?:auction|copart|manheim|iaa|adesa)\b/i.test(source.description)) {
    return { candidates: [], notice: "Verify the vehicle or stock link and check whether this is a purchase, fee, or repair before choosing an account." };
  }
  const linked = linkedTransferRows(state);
  const possibleTransfer = state.rows.some(row => row.kind === "BANK" && row.status === "POSTED" && row.accountId !== source.accountId &&
    row.cents === -source.cents && daysBetween(row.date, source.date) <= 3 && !linked.has(row.id));
  if (linked.has(rowId) || possibleTransfer || possiblePayoutRows(state).has(rowId) || processorPayoutRows(state).has(rowId) ||
    /\b(?:transfer|autopay|credit card payment)\b/i.test(source.description)) {
    return { candidates: [], notice: "Check whether this is an internal transfer or processor payout before categorizing it as income or expense." };
  }
  const rule = allocationSuggestion(state, source);
  const rows = new Map(state.rows.map(row => [row.id, row]));
  const normalized = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");
  const sourceKey = normalized(source.description);
  const choices = new Map<string, ReviewCandidate>();
  for (const prior of state.allocations) {
    if (!["APPROVED", "EXPORTED", "CONFIRMED"].includes(prior.status) || prior.lines.length !== 1 || prior.rowId === rowId) continue;
    const example = rows.get(prior.rowId);
    if (!example || example.kind !== "BANK" || example.status !== "POSTED" || example.date > source.date ||
      Math.sign(example.cents) !== Math.sign(source.cents)) continue;
    const identical = normalized(example.description) === sourceKey;
    const overlap = evidenceOverlap(example.description, source.description);
    if (!overlap || (!identical && overlap < 2)) continue;
    const { account, pathway } = prior.lines[0];
    const key = JSON.stringify([account, pathway ?? ""]);
    const existing = choices.get(key);
    if (existing) {
      existing.signals.frequency++;
      existing.signals.overlap = Math.max(existing.signals.overlap, overlap);
    } else choices.set(key, { id: prior.id, label: account + (pathway ? " · " + pathway : ""), reasons: [],
      signals: { ...signals, overlap, frequency: 1 }, allocation: { account, pathway } });
  }
  for (const item of choices.values()) item.reasons.push(item.signals.frequency + (item.signals.frequency === 1 ? " similar previously approved allocation" : " similar previously approved allocations"));
  if (rule) {
    const key = JSON.stringify([rule.account, rule.pathway ?? ""]);
    const existing = choices.get(key);
    if (existing) { existing.signals.explicitRule = true; existing.reasons.unshift("An approved recurring rule applies."); }
    else choices.set(key, { id: "approved-rule", label: rule.account + (rule.pathway ? " · " + rule.pathway : ""), reasons: ["An approved recurring rule applies."],
      signals: { ...signals, explicitRule: true }, allocation: { account: rule.account, pathway: rule.pathway } });
  }
  return { candidates: [...choices.values()].sort((a, b) => Number(b.signals.explicitRule) - Number(a.signals.explicitRule) ||
    b.signals.overlap - a.signals.overlap || b.signals.frequency - a.signals.frequency || a.id.localeCompare(b.id)).slice(0, 6) };
}
