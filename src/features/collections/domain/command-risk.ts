/** Analytical aging uses fixed calendar-day bands, independent of operational grace settings. */
export const RISK_BUCKETS = ["CURRENT", "D1_30", "D31_60", "D61_90", "D91_PLUS"] as const;
export type RiskBucket = (typeof RISK_BUCKETS)[number];
export const RISK_DESTINATIONS = [...RISK_BUCKETS, "CLOSED", "UNKNOWN"] as const;
export type RiskDestination = (typeof RISK_DESTINATIONS)[number];
export const RISK_LABELS: Record<RiskDestination, string> = {
  CURRENT: "Current", D1_30: "1–30 days", D31_60: "31–60 days", D61_90: "61–90 days", D91_PLUS: "91+ days",
  CLOSED: "Confirmed closed", UNKNOWN: "Unconfirmed / missing"
};

export function riskBucket(days: number): RiskBucket {
  return days <= 0 ? "CURRENT" : days <= 30 ? "D1_30" : days <= 60 ? "D31_60" : days <= 90 ? "D61_90" : "D91_PLUS";
}

export function recentRiskMonths(today: string): string[] {
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  return Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(year, month - 6 + i, 1)).toISOString().slice(0, 7));
}

export type RiskRun = { id: string; asOf: string; committedAt: string; sourceRows: number | null; omittedAccounts: number | null; sourceComplete?: boolean };
export type RiskSnapshot = {
  runId: string; accountId: string; accountLabel: string; accountRef: string | null;
  daysPastDue: number; totalBalanceCents: number; amountDueCents: number;
  confirmedClosedOn: string | null;
};

export function selectRiskRuns(runs: readonly RiskRun[], today: string) {
  const sorted = [...runs].filter(r => r.asOf <= today).sort((a, b) => b.asOf.localeCompare(a.asOf) || b.committedAt.localeCompare(a.committedAt) || b.id.localeCompare(a.id));
  return recentRiskMonths(today).map(month => ({ month, run: sorted.find(r => r.asOf.startsWith(`${month}-`)) ?? null }));
}

const pct = (n: number, d: number) => d ? Math.round(1000 * n / d) / 10 : null;
const blank = () => Object.fromEntries(RISK_BUCKETS.map(b => [b, 0])) as Record<RiskBucket, number>;

/** Each monthly report point uses exactly one committed source run, never per-account dates. */
export function buildCommandRisk(runs: readonly RiskRun[], snapshots: readonly RiskSnapshot[], today: string) {
  const selected = selectRiskRuns(runs, today);
  const points = selected.map(({ month, run }) => {
    if (!run) return { month, run, observation: null };
    const records = snapshots.filter(s => s.runId === run.id);
    const unique = new Set(records.map(s => s.accountId));
    // The source count is available only for an org-wide manager view; current assignment scopes
    // must not reveal company-wide row counts. Duplicate or incomplete source rows fail closed.
    const complete = run.sourceComplete !== false && unique.size === records.length && (run.sourceRows === null || records.length === run.sourceRows);
    const counts = blank();
    let pastDueCents = 0, balanceCents = 0;
    for (const s of records) {
      counts[riskBucket(s.daysPastDue)]++;
      balanceCents += s.totalBalanceCents;
      if (s.daysPastDue > 0) pastDueCents += s.amountDueCents;
    }
    const validMoney = Number.isSafeInteger(pastDueCents) && Number.isSafeInteger(balanceCents);
    return { month, run, observation: { coverage: complete && validMoney, rowCount: records.length, counts,
      pastDueCount: records.length - counts.CURRENT, pastDuePercent: pct(records.length - counts.CURRENT, records.length), pastDueCents, balanceCents } };
  });
  const previous = points.at(-2)!, current = points.at(-1)!;
  const available = previous.observation?.coverage && current.observation?.coverage && previous.run && current.run;
  const from = available ? snapshots.filter(s => s.runId === previous.run!.id) : [];
  const now = new Map((available ? snapshots.filter(s => s.runId === current.run!.id) : []).map(s => [s.accountId, s]));
  const seenBefore = new Set(from.map(s => s.accountId));
  const movements = from.map(s => {
    const later = now.get(s.accountId);
    const destination: RiskDestination = later ? riskBucket(later.daysPastDue) : s.confirmedClosedOn && s.confirmedClosedOn > previous.run!.asOf && s.confirmedClosedOn <= current.run!.asOf ? "CLOSED" : "UNKNOWN";
    return { accountId: s.accountId, label: s.accountLabel, reference: s.accountRef, from: riskBucket(s.daysPastDue), to: destination,
      previousDays: s.daysPastDue, currentDays: later?.daysPastDue ?? null, confirmedClosedOn: destination === "CLOSED" ? s.confirmedClosedOn : null };
  });
  const rows = RISK_BUCKETS.map(bucket => {
    const accounts = movements.filter(m => m.from === bucket);
    return { bucket, total: accounts.length, cells: RISK_DESTINATIONS.map(to => {
      const count = accounts.filter(m => m.to === to).length;
      return { to, count, percent: pct(count, accounts.length) };
    }) };
  });
  const late = movements.filter(m => m.from !== "CURRENT");
  const improved = movements.filter(m => RISK_BUCKETS.indexOf(m.to as RiskBucket) >= 0 && RISK_BUCKETS.indexOf(m.to as RiskBucket) < RISK_BUCKETS.indexOf(m.from)).length;
  const worse = movements.filter(m => RISK_BUCKETS.indexOf(m.to as RiskBucket) > RISK_BUCKETS.indexOf(m.from)).length;
  return { today, points, matrix: { available: Boolean(available), previousAsOf: previous.run?.asOf ?? null, currentAsOf: current.run?.asOf ?? null,
    rows, movements, total: movements.length, newlyReported: available ? [...now.keys()].filter(id => !seenBefore.has(id)).length : null,
    matched: movements.filter(m => m.to !== "CLOSED" && m.to !== "UNKNOWN").length,
    unknown: movements.filter(m => m.to === "UNKNOWN").length, closed: movements.filter(m => m.to === "CLOSED").length,
    improved, worse, cured: late.filter(m => m.to === "CURRENT").length, curePercent: pct(late.filter(m => m.to === "CURRENT").length, late.length), lateBase: late.length } };
}

export type CommandRisk = ReturnType<typeof buildCommandRisk>;
