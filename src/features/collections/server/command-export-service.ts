import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { checkCommandExport, parseCommandExport, type CommandExportReport } from "../domain/command-export";
import { financialRange, PAYMENT_GROUPS } from "../domain/command-financial";
import { chicagoToday } from "../domain/money-dates";
import { RISK_BUCKETS, RISK_LABELS } from "../domain/command-risk";
import { collectionsAccess, recordAccountEvent } from "./access";
import { csvCell } from "./account-service";
import { getCommandCenter } from "./command-center-service";
import { getCommandFinancial } from "./command-financial-service";
import { getCommandRisk } from "./command-risk-service";

type Query = ReturnType<typeof parseCommandExport>;
const dollars = (cents: number | null | undefined) => cents == null ? null : (cents / 100).toFixed(2);
const openAccountsNote = "The existing financial source remains authoritative during parallel testing; amounts depend on validated source coverage. Blank amounts are unavailable, not zero.";
const evidenceNote = "Recorded evidence registers can overlap and do not establish verified settled cash. Excluded transactions are not included in monetary totals.";
const performanceNote = "Recorded staff activity on visible accounts. Assigned counts are current, not historical. Promise outcomes are not independently verified cash receipts.";
const riskNote = "One committed Active Accounts report per calendar month. Missing or incomplete report data is unavailable; absent accounts are not presumed paid off.";
const scopeName = (isAdmin: boolean) => isAdmin ? "Authorized organization accounts" : "Assigned / visible accounts";

async function loadReport(actor: AuthenticatedUser | null, q: Query): Promise<CommandExportReport> {
  if (q.sheet === "payments" || q.sheet === "performance") {
    const range = financialRange(q, chicagoToday());
    if (range.error) throw new CollectionsError(range.error);
    const data = await getCommandFinancial(actor, q.sheet, q, { allRows: true });
    if (data.range.error || (data.sheet === "performance" && data.staff !== q.staff) || (data.sheet === "payments" && data.detail !== q.detail)) throw new CollectionsError("The selected report filter is not available to you; no wider export was produced.", 400);
    const meta = { scope: scopeName(data.isAdmin), period: `${data.range.from} through ${data.range.to} (Chicago business dates)`, coverage: "Recorded evidence only; completeness not established" };
    if (data.sheet === "payments") {
      if (q.table === "summary") return { ...meta, title: "Payment evidence summary", notes: evidenceNote, headers: ["Evidence", "Records", "Receipts USD", "Returns USD", "Net recorded USD", "Claims USD", "Unresolved claims USD"], rows: data.totals.map(row => {
        const ledger = row.count > 0 && (row.group === "history" || row.group === "shadow");
        const claims = row.count > 0 && row.group === "reported";
        return [row.label, row.count, ledger ? dollars(row.receivedCents) : null, ledger ? dollars(row.reversedCents) : null, ledger ? dollars(row.netCents) : null, claims ? dollars(row.reportedCents) : null, claims ? dollars(row.pendingCents) : null];
      }) };
      return { ...meta, title: `Supporting payment evidence — ${PAYMENT_GROUPS.find(([group]) => group === q.detail)?.[1] ?? "All evidence"}`, notes: evidenceNote, headers: ["Date", "Account", "Evidence", "Type", "Amount USD", "Source / status", "Method", "Exception"], rows: data.rows.map(row => [row.date, row.accountName, PAYMENT_GROUPS.find(([group]) => group === row.group)?.[1], row.type, row.group === "exceptions" ? null : dollars(row.amountCents), row.status, "method" in row ? row.method : null, row.issue]) };
    }
    if (q.table === "staff") return { ...meta, title: "Collector activity by staff", notes: performanceNote, headers: ["Staff", "Assigned now", "Worked", "Contact logs", "Successful accounts", "Sent messages", "Promises made", "Promises due", "Kept", "Partial", "Broken", "Payment reports"], rows: data.collectors.map(row => [row.name, row.assigned, row.accountsWorked, row.attempts, row.successfulAccounts, row.messages, row.promisesMade, row.promisesDue, row.kept, row.partial, row.broken, row.paymentReports]) };
    return { ...meta, title: `Recorded activity — ${q.staff === "all" ? "All visible staff" : data.collectors.find(row => row.id === q.staff)?.name ?? "Selected staff"}`, notes: performanceNote, headers: ["Date", "Staff", "Account", "Activity", "Context", "Outcome"], rows: data.rows.map(row => [row.date, row.staffName, row.accountName, row.kind, row.context, row.outcome]) };
  }
  if (q.sheet === "risk") {
    const data = await getCommandRisk(actor);
    const matrix = data.matrix;
    const meta = { scope: data.scope, period: `${matrix.previousAsOf ?? "Prior report missing"} through ${matrix.currentAsOf ?? "Current report missing"}`, coverage: matrix.available ? "Comparable committed snapshots" : "Comparison unavailable", notes: riskNote };
    if (q.table === "trend") return { ...meta, title: "Six-month delinquency trend", period: `${data.points[0]?.month ?? ""} through ${data.points.at(-1)?.month ?? ""}`, coverage: `${data.points.filter(point => point.observation?.coverage).length} of 6 usable monthly snapshots`, headers: ["Month", "Report as of", "Coverage", "Reported accounts", "Omitted at import (manager only)", ...RISK_BUCKETS.map(key => RISK_LABELS[key]), "Past due %", "Past due USD", "Balance USD"], rows: data.points.map(point => {
      const o = point.observation?.coverage ? point.observation : null;
      return [point.month, point.run?.asOf, o ? "Usable" : point.run ? "Incomplete" : "Missing", o?.rowCount, point.run?.omittedAccounts, ...RISK_BUCKETS.map(key => o?.counts[key]), o?.pastDuePercent, dollars(o?.pastDueCents), dollars(o?.balanceCents)];
    }) };
    if (q.table === "vintage") {
      const vintage = data.history.vintage;
      if (!vintage.available) throw new CollectionsError("Usable current vintage evidence is unavailable.", 409);
      return { ...meta, title: "Reported portfolio by contract vintage", period: vintage.asOf ?? "Report date unavailable", coverage: "Latest usable reported portfolio, not all originated contracts", notes: "Observed contract date is from active report records; this is not static-pool vintage performance or historical origination population.", headers: ["Contract month", "Reported accounts", "Late accounts", "Late %", "Balance USD", "Past due USD"], rows: vintage.rows.map(row => [row.month, row.accountCount, row.lateCount, row.latePercent, dollars(row.balanceCents), dollars(row.pastDueCents)]) };
    }
    if (q.table === "recovery") {
      const recovery = data.history.recovery;
      if (!recovery) throw new CollectionsError("Recovery trend export is restricted to Collections managers.", 403);
      return { ...meta, title: "Recorded recovery and charge-off evidence", period: `${recovery.rows[0]?.month ?? ""} through ${recovery.rows.at(-1)?.month ?? ""}`, coverage: recovery.issue ?? "Internal recorded events only, not complete portfolio loss history", notes: "Recorded repo sales, approved charge-offs and received recoveries are distinct evidence classes, not confirmed financial postings or settled cash. Blank amounts are unavailable. Counts include exception records.", headers: ["Month", "Sale records", "Sale proceeds USD", "Sale exceptions", "Costs USD", "Deficiency USD", "Surplus USD", "Approved charge-off records", "Approved charge-offs USD", "Charge-off exceptions", "Recovery records", "Reported recovery USD", "Recovery exceptions"], rows: recovery.rows.map(row => [row.month, row.sale.count, dollars(row.sale.cents), row.sale.issues, dollars(row.costCents), dollars(row.deficiencyCents), dollars(row.surplusCents), row.approved.count, dollars(row.approved.cents), row.approved.issues, row.recovery.count, dollars(row.recovery.cents), row.recovery.issues]) };
    }
    if (!matrix.available) throw new CollectionsError("Insufficient comparable history for this report. Import and verify both months before exporting.", 409);
    if (q.table === "matrix") return { ...meta, title: "Monthly migration matrix", headers: ["Prior bucket", "Prior count", "Destination", "Accounts", "Percent of prior bucket"], rows: matrix.rows.flatMap(row => row.cells.map(cell => [RISK_LABELS[row.bucket], row.total, RISK_LABELS[cell.to], cell.count, cell.percent])) };
    const search = (q.riskQ ?? "").trim().toLowerCase();
    const matches = matrix.movements.filter(row => row.from === q.riskFrom && row.to === q.riskTo && (row.reference ?? "").toLowerCase().includes(search));
    return { ...meta, title: `Migration evidence — ${RISK_LABELS[q.riskFrom as keyof typeof RISK_LABELS]} to ${RISK_LABELS[q.riskTo as keyof typeof RISK_LABELS]}`, coverage: `${meta.coverage}${search ? "; deal-reference search applied" : ""}`, headers: ["Account", "Deal reference", "Prior days late", "Later days late", "Evidence"], rows: matches.map(row => [row.label, row.reference, row.previousDays, row.currentDays, row.confirmedClosedOn ? `Confirmed ${row.confirmedClosedOn}` : row.to === "UNKNOWN" ? "Absent from later report" : "Matched snapshot"]) };
  }
  const data = await getCommandCenter(actor), p = data.portfolio;
  const meta = { scope: data.visibleScope === "ASSIGNED" ? "Assigned accounts" : "Authorized accounts", period: `Business day ${chicagoToday()}; committed report ${data.asOf ?? "missing"}`, coverage: `${data.freshness}; ${data.coverageGapAccounts} unmatched account evidence records`, notes: openAccountsNote };
  if (q.sheet === "overview") return { ...meta, title: "Command Center executive summary", headers: ["Measure", "Accounts", "USD", "Percent"], rows: [["Visible open accounts", p.count, p.balanceCents == null ? null : dollars(p.balanceCents), null], ["Current accounts", p.currentAccounts, null, null], ["Delinquent open accounts", p.delinquentAccounts, dollars(p.delinquentCents), p.pastDuePercent], ...data.operations.map(op => [op.label, op.count, dollars(op.amountCents), null])] };
  if (q.sheet === "portfolio" && q.table === "aging") return { ...meta, title: "Portfolio aging", headers: ["Aging bucket", "Accounts", "Account share %", "Balance USD", "Balance share %", "Past due USD", "Average days late"], rows: p.analyticalBuckets.map(b => [b.label, b.count, b.percent, dollars(b.balanceCents), b.balancePercent, dollars(b.pastDueCents), b.averageDaysPastDue]) };
  if (q.sheet === "portfolio") return { ...meta, title: "Contract mix", headers: ["Contract type", "Accounts", "Outstanding balance USD"], rows: p.types.map(t => [t.label, t.count, dollars(t.balanceCents)]) };
  if (q.table === "priorities") return { ...meta, title: "Daily priorities", notes: `${openAccountsNote} Priorities can overlap and should not be summed.`, headers: ["Priority", "Accounts", "Amount USD"], rows: data.operations.map(op => [op.label, op.count, dollars(op.amountCents)]) };
  const detail = q.detail as keyof typeof data.operationDetails;
  if (detail === "payments-due" && data.freshness !== "CURRENT") throw new CollectionsError("Current committed import required for installment evidence export.", 409);
  const amountKnown = data.operations.find(op => op.key === detail)?.amountCents != null;
  return { ...meta, coverage: `${meta.coverage}; complete evidence amount ${amountKnown ? "available" : "unavailable"}`, notes: `${openAccountsNote} Individual evidence records do not prove all scheduled dates or promise amounts are available.`, title: detail === "payments-due" ? "Today's scheduled installment evidence" : "Today's open promise evidence", headers: ["Account", "Date", "Evidence source", "Amount USD"], rows: data.operationDetails[detail].map(row => [row.name, row.date, row.source, dollars(row.amountCents)]) };
}

export async function getCommandExport(actor: AuthenticatedUser | null, query: Query) {
  const permission = query.sheet === "risk" && query.table === "recovery" ? "APPROVE_MONEY" : ["risk", "payments", "performance"].includes(query.sheet) ? "VIEW_DASHBOARD" : "VIEW";
  const access = await collectionsAccess(actor, permission);
  const report = checkCommandExport(await loadReport(actor, query));
  const releaseAccess = await collectionsAccess(actor, permission);
  if (releaseAccess.organizationId !== access.organizationId || releaseAccess.role !== access.role || releaseAccess.actor.id !== access.actor.id) throw new CollectionsError("Collections access changed while the report was loading. Refresh and try again.", 403);
  // Audit must succeed before releasing the file or printable data; never audit customer names or search values.
  await recordAccountEvent(prisma, { organizationId: access.organizationId, userId: access.actor.id, type: "COLLECTIONS_EXPORT", reason: `Command Center ${query.format === "print" ? "print view" : "CSV"}`, after: { sheet: query.sheet, table: query.table, count: report.rows.length, period: report.period, coverage: report.coverage, detail: query.detail, staff: query.staff, riskFrom: query.riskFrom, riskTo: query.riskTo, searched: Boolean(query.riskQ?.trim()) } });
  return report;
}

export function commandExportCsv(report: CommandExportReport) {
  checkCommandExport(report);
  // Metadata is mandatory even for empty evidence registers. Each preamble line has the same column count as the report.
  const preamble = [["Report", report.title], ["Scope", report.scope], ["Period", report.period], ["Coverage", report.coverage], ["Notes", report.notes], ["Records", report.rows.length]].map(row => [...row, ...Array(Math.max(0, report.headers.length - row.length)).fill("")]);
  return [...preamble, report.headers, ...report.rows].map(row => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
