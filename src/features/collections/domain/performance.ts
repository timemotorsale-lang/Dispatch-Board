import { addDays, dateOnly, daysBetween, parseBusinessDate, toYmd } from "./money-dates";
import type { InstallmentState } from "./ledger";

export const PERFORMANCE_PERIODS = ["today", "yesterday", "week", "previous-week", "month", "previous-month", "quarter", "year", "previous-year", "30", "60", "90", "180", "365", "custom"] as const;
export type PerformancePeriod = typeof PERFORMANCE_PERIODS[number];
export type PerformanceRange = { period: PerformancePeriod; from: string; to: string };
export function performanceRange(input: Record<string, unknown>, today: string): PerformanceRange {
  const period = input.period === undefined ? "month" : input.period;
  if (typeof period !== "string" || !PERFORMANCE_PERIODS.includes(period as PerformancePeriod)) throw new Error("Choose a supported reporting period.");
  const month = today.slice(0, 7) + "-01";
  const monday = addDays(today, -((dateOnly(today).getUTCDay() + 6) % 7));
  let from = month, to = today;
  switch (period) {
    case "today": from = today; break;
    case "yesterday": from = to = addDays(today, -1); break;
    case "week": from = monday; break;
    case "previous-week": from = addDays(monday, -7); to = addDays(monday, -1); break;
    case "previous-month": to = addDays(month, -1); from = to.slice(0, 7) + "-01"; break;
    case "quarter": from = today.slice(0, 4) + "-" + String(Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0") + "-01"; break;
    case "year": from = today.slice(0, 4) + "-01-01"; break;
    case "previous-year": from = String(Number(today.slice(0, 4)) - 1) + "-01-01"; to = addDays(today.slice(0, 4) + "-01-01", -1); break;
    case "30": case "60": case "90": case "180": case "365": from = addDays(today, 1 - Number(period)); break;
    case "custom": from = typeof input.from === "string" ? input.from : ""; to = typeof input.to === "string" ? input.to : ""; break;
  }
  if (parseBusinessDate(from) !== from || parseBusinessDate(to) !== to || from > to || to > today || daysBetween(from, to) > 365) throw new Error("Choose valid business dates through today, up to 366 days.");
  return { period: period as PerformancePeriod, from, to };
}
/** Fixed calendar goals stay stable across days; rolling periods are not target intervals. */
export function targetPeriod(range: PerformanceRange): PerformanceRange | null {
  const nextMonth = (from: string, months: number) => {
    const d = dateOnly(from); d.setUTCMonth(d.getUTCMonth()+months); return toYmd(d)!;
  };
  switch (range.period) {
    case "week": return {...range,to:addDays(range.from,6)};
    case "month": return {...range,to:addDays(nextMonth(range.from,1),-1)};
    case "quarter": return {...range,to:addDays(nextMonth(range.from,3),-1)};
    case "year": return {...range,to:addDays(nextMonth(range.from,12),-1)};
    case "custom": case "previous-week": case "previous-month": case "previous-year": case "today": case "yesterday": return range;
    default: return null;
  }
}
export const percentage = (numerator: number, denominator: number) => denominator > 0 ? Math.round(numerator / denominator * 1000) / 10 : null;
/** Reporting only: independent of operational grace, recovery and contact rules. */
export const AGING_BANDS = [
  { key: "current", label: "Current", min: 0, max: 0 },
  { key: "1-15", label: "1–15 days", min: 1, max: 15 },
  { key: "16-30", label: "16–30 days", min: 16, max: 30 },
  { key: "31-60", label: "31–60 days", min: 31, max: 60 },
  { key: "61-90", label: "61–90 days", min: 61, max: 90 },
  { key: "91-120", label: "91–120 days", min: 91, max: 120 },
  { key: "121-180", label: "121–180 days", min: 121, max: 180 },
  { key: "181+", label: "181+ days", min: 181, max: Infinity },
] as const;
/** Finer analytical bands. Retain existing API keys and report links. */
export const DETAILED_AGING_BANDS = [
  AGING_BANDS[0],
  { key: "1-7", label: "1-7 days", min: 1, max: 7 },
  { key: "8-15", label: "8-15 days", min: 8, max: 15 },
  AGING_BANDS[2],
  { key: "31-45", label: "31-45 days", min: 31, max: 45 },
  { key: "46-60", label: "46-60 days", min: 46, max: 60 },
  ...AGING_BANDS.slice(4),
] as const;
export function detailedAgingBand(days: number) {
  return Number.isSafeInteger(days) && days >= 0 ? DETAILED_AGING_BANDS.find(b => days >= b.min && days <= b.max)?.key ?? "unknown" : "unknown";
}
export type AgingBand = typeof AGING_BANDS[number]["key"];
export function agingBand(days: number): AgingBand | "unknown" {
  if (!Number.isSafeInteger(days) || days < 0) return "unknown";
  return AGING_BANDS.find(b => days >= b.min && days <= b.max)?.key ?? "unknown";
}
type AgingRow = { accountId: string; daysPastDue: number; totalBalanceCents: number; amountDueCents: number };
export function agingSummary(rows: readonly AgingRow[]) {
  const bands = [...AGING_BANDS.map(b => ({key:b.key as AgingBand | "unknown",label:b.label})), {key:"unknown" as const,label:"Unverified days"}]
    .map(b => ({...b,count:0,balanceCents:0,amountDueCents:0}));
  for (const row of rows) {
    const b = bands.find(b => b.key === agingBand(row.daysPastDue))!;
    b.count++; b.balanceCents += row.totalBalanceCents; b.amountDueCents += row.amountDueCents;
  }
  const detailedBands = [...DETAILED_AGING_BANDS.map(b => ({key:b.key,label:b.label})), {key:"unknown",label:"Unverified days"}].map(b=>({...b,count:0,balanceCents:0,amountDueCents:0}));
  for (const row of rows) {
    const b=detailedBands.find(b=>b.key===detailedAgingBand(row.daysPastDue))!;
    b.count++; b.balanceCents+=row.totalBalanceCents; b.amountDueCents+=row.amountDueCents;
  }
  const known = rows.filter(r => agingBand(r.daysPastDue) !== "unknown");
  const balance = known.reduce((n,r)=>n+r.totalBalanceCents,0);
  const delinquent = known.filter(r=>r.daysPastDue>0);
  return { detailedBands:detailedBands.map(b=>({...b,percent:percentage(b.count,rows.length)})), bands: bands.map(b=>({...b,percent:percentage(b.count,rows.length)})), count: rows.length,
    balanceCents: rows.reduce((n,r)=>n+r.totalBalanceCents,0),
    delinquentCount:delinquent.length, delinquencyRate:percentage(delinquent.length,known.length),
    over30: known.filter(r=>r.daysPastDue>30).length, over60:known.filter(r=>r.daysPastDue>60).length, over90:known.filter(r=>r.daysPastDue>90).length,
    delinquentBalanceRate: known.every(r=>r.totalBalanceCents>=0) ? percentage(delinquent.reduce((n,r)=>n+r.totalBalanceCents,0),balance) : null };
}
/** Only matched accounts with known days participate; absence is never a cure. */
export function agingMovement(first: readonly AgingRow[], last: readonly AgingRow[]) {
  const end = new Map(last.map(r=>[r.accountId,r]));
  const pairs = first.flatMap(a => { const b=end.get(a.accountId); return b && agingBand(a.daysPastDue)!=="unknown" && agingBand(b.daysPastDue)!=="unknown" ? [{a,b}] : []; });
  const delinquent=pairs.filter(({a})=>a.daysPastDue>0), current=pairs.filter(({a})=>a.daysPastDue===0);
  const rank=(days:number)=>AGING_BANDS.findIndex(b=>b.key===agingBand(days));
  const cured=delinquent.filter(({b})=>b.daysPastDue===0).length;
  const rolled=pairs.filter(({a,b})=>rank(b.daysPastDue)>rank(a.daysPastDue)).length;
  const improved=delinquent.filter(({a,b})=>rank(b.daysPastDue)<rank(a.daysPastDue)).length;
  const newlyLate=current.filter(({b})=>b.daysPastDue>0).length;
  return {comparable:pairs.length,delinquent:delinquent.length,cured,rate:percentage(cured,delinquent.length),rolled,rollRate:percentage(rolled,pairs.length),improved,newlyLate,newDelinquencyRate:percentage(newlyLate,current.length)};
}
export const RIGHT_PARTY_OUTCOMES = ["SPOKE_WITH_CUSTOMER", "PROMISE_MADE", "PLAN_MADE", "PAYMENT_REPORTED", "REFUSED", "DISPUTE", "HARDSHIP"];
export function receiptWindows(range: PerformanceRange) {
  const windows: { from: string; to: string }[] = [];
  for (let from = range.from; from <= range.to; from = addDays(from, 7)) windows.push({ from, to: addDays(from, 6) < range.to ? addDays(from, 6) : range.to });
  return windows;
}
export function installmentPerformance(rows: readonly InstallmentState[], range: PerformanceRange) {
  const due = rows.filter(r => r.dueDate >= range.from && r.dueDate <= range.to && r.amountCents > 0);
  let onTime = 0, early = 0, late = 0, unpaid = 0, partial = 0, daysLate = 0, scheduledCents = 0, satisfiedCents = 0;
  const distribution=Object.fromEntries(AGING_BANDS.map(b=>[b.key,0])) as Record<AgingBand,number>;
  const detailedDistribution: Record<string,number> = Object.fromEntries(DETAILED_AGING_BANDS.map(b=>[b.key,0]));
  const installments: {number:number;dueDate:string;paidOn:string|null;amountCents:number;paidCents:number;daysLate:number;status:"on-time"|"late"|"unpaid";band:string}[]=[];
  let longestDaysLate=0, overdueUnpaid=0, dueTodayUnpaid=0, consecutiveOnTime=0;
  for (const r of [...due].sort((a,b)=>a.dueDate.localeCompare(b.dueDate)||a.number-b.number)) {
    scheduledCents += r.amountCents;
    satisfiedCents += Math.min(r.amountCents, Math.max(0, r.paidCents));
    if (r.paidCents >= r.amountCents && r.paidOn && r.paidOn <= range.to) {
      const days=Math.max(0,daysBetween(r.dueDate,r.paidOn));
      const band=agingBand(days);
      if (band!=="unknown") distribution[band]++;
      const detailBand=detailedAgingBand(days);
      if(detailBand!=="unknown") detailedDistribution[detailBand]++;
      installments.push({number:r.number,dueDate:r.dueDate,paidOn:r.paidOn,amountCents:r.amountCents,paidCents:r.paidCents,daysLate:days,status:days?"late":"on-time",band:detailBand});
      if (!days) { onTime++; consecutiveOnTime++; if (r.paidOn < r.dueDate) early++; }
      else { late++; daysLate += days; longestDaysLate=Math.max(longestDaysLate,days); consecutiveOnTime=0; }
    } else { installments.push({number:r.number,dueDate:r.dueDate,paidOn:null,amountCents:r.amountCents,paidCents:r.paidCents,daysLate:Math.max(0,daysBetween(r.dueDate,range.to)),status:"unpaid",band:"unpaid"}); unpaid++; consecutiveOnTime=0; if (r.paidCents > 0) partial++; if(r.dueDate<range.to){overdueUnpaid++;longestDaysLate=Math.max(longestDaysLate,daysBetween(r.dueDate,range.to));}else dueTodayUnpaid++; }
  }
  return { due: due.length, scheduledCents, satisfiedCents, onTime, early, late, unpaid, partial,
    onTimePercent: percentage(onTime, due.length), satisfactionPercent: percentage(satisfiedCents, scheduledCents),
    averageDaysLate: late ? Math.round(daysLate / late * 10) / 10 : null, distribution, detailedDistribution, installments, longestDaysLate, overdueUnpaid,dueTodayUnpaid,consecutiveOnTime };
}
type Receipt = { id: string; accountId: string; paidDate: string; amountCents: number; receiptStatus: string; applicationStatus: string; transactionId: string | null; tender: string };
/** Mutually exclusive receipt cohorts; applied is a subset of receipts, not additional money. Current application evidence, not historical as-of. */
export function receiptPerformance(rows: readonly Receipt[]) {
  const idCounts = new Map<string, number>(), txCounts = new Map<string, number>();
  for (const row of rows) { idCounts.set(row.id, (idCounts.get(row.id) ?? 0) + 1); if (row.transactionId) txCounts.set(row.transactionId, (txCounts.get(row.transactionId) ?? 0) + 1); }
  const result = { receivedCents: 0, receivedCount: 0, appliedCents: 0, pendingCents: 0, reversedCents: 0, reviewCents: 0, reviewCount: 0, reportedCount: 0, voidCount: 0 };
  const tenders = new Map<string, { tender: string; count: number; cents: number }>();
  const daily = new Map<string, { date: string; receivedCents: number; appliedCents: number }>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (idCounts.get(row.id)! > 1 || row.receiptStatus === "REVIEW") { result.reviewCount++; continue; }
    if (row.receiptStatus === "VOID") { result.voidCount++; continue; }
    if (row.receiptStatus !== "RECEIVED") { result.reportedCount++; continue; }
    result.receivedCents += row.amountCents; result.receivedCount++;
    const tender = tenders.get(row.tender) ?? { tender: row.tender, count: 0, cents: 0 };
    tender.count++; tender.cents += row.amountCents; tenders.set(row.tender, tender);
    const date = daily.get(row.paidDate) ?? { date: row.paidDate, receivedCents: 0, appliedCents: 0 };
    date.receivedCents += row.amountCents;
    if (row.applicationStatus === "APPLIED" && row.transactionId && txCounts.get(row.transactionId) === 1) { result.appliedCents += row.amountCents; date.appliedCents += row.amountCents; }
    else if (row.applicationStatus === "REVERSED" && row.transactionId && txCounts.get(row.transactionId) === 1) result.reversedCents += row.amountCents;
    else if (["PENDING", "SOURCE_REVIEW"].includes(row.applicationStatus) && !row.transactionId) result.pendingCents += row.amountCents;
    else { result.reviewCents += row.amountCents; result.reviewCount++; }
    daily.set(row.paidDate, date);
  }
  return { ...result, tenders: [...tenders.values()].sort((a,b)=>a.tender.localeCompare(b.tender)), daily: [...daily.values()].sort((a,b)=>a.date.localeCompare(b.date)) };
}
export const businessDay = (value: Date) => toYmd(value)!;
