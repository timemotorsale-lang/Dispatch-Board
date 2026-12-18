import type { Prisma } from "@prisma/client";
import { getStaffExecutionFlags } from "@/lib/staff-execution-flags";
import { addReportDays, isReportWorkingDay, reportBusinessDate, resolveReportPeriod, type ReportCalendar } from "@/lib/reporting/calendar";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import { loadReportingCalendar, reportingExpectations } from "./calendar-service";
import { storedTimeOffWindows } from "@/server/time-attendance/time-off-windows";
import type { AuthenticatedUser } from "@/server/auth/store";

const organizationId = INITIAL_ORGANIZATION.id;
const RECENT_DAYS = 42;

export async function approvedLeaveDays(client: Pick<Prisma.TransactionClient, "timeOffRequest">, userId: string, calendar: ReportCalendar, from: string, through: string) {
  const rangeStart = resolveReportPeriod(from, "DAILY", calendar).startsAt;
  const rangeEnd = resolveReportPeriod(through, "DAILY", calendar).endsAt;
  const records = await client.timeOffRequest.findMany({
    where: { organizationId, requesterUserId: userId, status: "APPROVED", requestType: { not: "PROTECTED_REFERRAL" }, startsAt: { lt: rangeEnd }, endsAt: { gt: rangeStart } },
    select: { startsAt: true, endsAt: true, evidence: true }
  });
  const windows = records.flatMap(storedTimeOffWindows);
  const days = new Set<string>();
  for (let day = from; day <= through; day = addReportDays(day, 1)) {
    const { startsAt, endsAt, dueAt } = resolveReportPeriod(day, "DAILY", calendar);
    if (windows.some(window => (window.startsAt <= startsAt && window.endsAt >= endsAt) ||
      (window.startsAt < dueAt && window.endsAt > startsAt))) days.add(day);
  }
  return days;
}

export async function readCatchUpEligibility(client: Prisma.TransactionClient, userId: string, date: string, calendar: ReportCalendar) {
  const businessDate = new Date(date + "T00:00:00Z");
  const [started, attended, expectation, leave] = await Promise.all([
    client.staffDay.findFirst({ where: { userId, boardDay: { date: businessDate }, startAcknowledgedAt: { not: null } }, select: { id: true } }),
    client.timeAttendanceSession.findFirst({ where: { organizationId, staffUserId: userId, workDate: businessDate, events: { some: { eventType: "CLOCK_IN", correctedByEventId: null } } }, select: { id: true } }),
    client.reportingExpectation.findUnique({ where: { organizationId_subjectUserId_cadence_periodStart: { organizationId, subjectUserId: userId, cadence: "DAILY", periodStart: date } }, select: { disposition: true } }),
    approvedLeaveDays(client, userId, calendar, date, date)
  ]);
  if (expectation && ["EXCUSED", "NOT_REQUIRED"].includes(expectation.disposition)) return { allowed: false, missingStart: !started };
  return { allowed: Boolean(started || attended || (expectation?.disposition === "REQUIRED" && !leave.has(date))), missingStart: !started };
}

export async function readReportsToFinish(user: AuthenticatedUser, now = new Date()) {
  const calendar = await loadReportingCalendar();
  const today = reportBusinessDate(now, calendar.timezone);
  const enabled = process.env.REPORTING_WRITES_ENABLED === "true" && getStaffExecutionFlags().endOfDayReportEnabled && user.isActive;
  if (!enabled) return { today, remind: false, items: [] };
  const from = addReportDays(today, -RECENT_DAYS);
  const [expectations, leave, legacy, attendance, scheduled] = await Promise.all([
    reportingExpectations(user, false, { cadence: "DAILY", from, to: addReportDays(today, -1) }),
    approvedLeaveDays(prisma, user.id, calendar, from, today),
    prisma.staffDay.findMany({ where: { userId: user.id, boardDay: { date: { gte: new Date(from + "T00:00:00Z"), lt: new Date(today + "T00:00:00Z") } }, dailyReports: { some: {} } }, select: { boardDay: { select: { date: true } } } }),
    prisma.timeAttendanceSession.findFirst({ where: { organizationId, staffUserId: user.id, workDate: new Date(today + "T00:00:00Z"), state: { in: ["OPEN", "ON_MEAL"] } }, select: { id: true } }),
    prisma.reportingExpectation.findFirst({ where: { organizationId, subjectUserId: user.id, cadence: "DAILY", periodStart: today, disposition: "REQUIRED" }, select: { id: true } })
  ]);
  const submittedDays = new Set(legacy.map(day => day.boardDay.date.toISOString().slice(0, 10)));
  const items = expectations
    .filter(item => item.status === "NEEDS_REVISION" || (item.status === "OVERDUE" && !leave.has(item.periodStart) && !submittedDays.has(item.periodStart)))
    .map(item => ({ date: item.periodStart, state: item.status === "NEEDS_REVISION" ? "Returned" : item.draft ? "Draft" : "Missing" }))
    .sort((a, b) => b.date.localeCompare(a.date));
  return { today, remind: Boolean(attendance || scheduled) && !leave.has(today), items };
}


export async function readTeamReportsToFinish(user: AuthenticatedUser, now = new Date()) {
  const calendar = await loadReportingCalendar();
  const today = reportBusinessDate(now, calendar.timezone);
  const from = addReportDays(today, -RECENT_DAYS), through = addReportDays(today, -1);
  const expectations = await reportingExpectations(user, true, { cadence: "DAILY", from, to: through });
  const pending = expectations.filter(item => item.status === "OVERDUE" || item.status === "NEEDS_REVISION");
  const subjects = [...new Set(pending.map(item => item.subjectUserId))];
  const [leave, legacy] = await Promise.all([
    Promise.all(subjects.map(async id => [id, await approvedLeaveDays(prisma, id, calendar, from, through)] as const)),
    prisma.staffDay.findMany({ where: { userId: { in: subjects }, boardDay: { date: { gte: new Date(from + "T00:00:00Z"), lt: new Date(today + "T00:00:00Z") } }, dailyReports: { some: {} } },
      select: { userId: true, boardDay: { select: { date: true } } } })
  ]);
  const leaveByUser = new Map(leave);
  const submitted = new Set(legacy.map(item => item.userId + ":" + item.boardDay.date.toISOString().slice(0, 10)));
  const items = pending.filter(item => item.status === "NEEDS_REVISION" ||
    (!leaveByUser.get(item.subjectUserId)?.has(item.periodStart) && !submitted.has(item.subjectUserId + ":" + item.periodStart)));
  return { today, items: items.map(item => {
    let elapsed = 0;
    for (let date = addReportDays(item.periodStart, 1); date < today; date = addReportDays(date, 1)) {
      if (isReportWorkingDay(date, calendar) && !leaveByUser.get(item.subjectUserId)?.has(date)) elapsed++;
    }
    return {
      id: item.id, date: item.periodStart, subject: item.subject, subjectUserId: item.subjectUserId,
      state: item.status === "NEEDS_REVISION" ? "Returned" : item.draft ? "Draft" : "Missing",
      followUp: item.status === "OVERDUE" && elapsed >= 2
    };
  }).sort((a, b) => Number(b.followUp) - Number(a.followUp) || a.date.localeCompare(b.date)) };
}
