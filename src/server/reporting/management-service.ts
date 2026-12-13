import type { AuthenticatedUser } from "@/server/auth/store";
import { assertAuthenticatedUser, isGeneralManager } from "@/server/policies/access";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { draftReportCalendar, reportBusinessDate, resolveReportPeriod, type ReportCadence } from "@/lib/reporting/calendar";
import { summarizeReportingCoverage, type ReportingCoverageRow } from "@/lib/reporting/coverage";
import { loadReportingCalendar, parseReportingCalendar, reportingOverdueAt } from "./calendar-service";
import { projectReportingExpectations, type ExpectationAssignment } from "@/lib/reporting/expectations";
import { storedTimeOffWindows } from "@/server/time-attendance/time-off-windows";

export async function reportingManagementCoverage(actor: AuthenticatedUser | null, date: string, cadence: ReportCadence, subjectUserId?: string) {
  const user = assertAuthenticatedUser(actor);
  if (!user.isActive || !isGeneralManager(user)) throw new Error("General Manager access is required for reporting coverage.");
  const calendar = await loadReportingCalendar();
  const period = resolveReportPeriod(date, cadence, calendar);
  const scope = { organizationId: INITIAL_ORGANIZATION.id, cadence, periodStart: period.startDate, ...(subjectUserId ? { subjectUserId } : {}) };
  const [expectations, series, assignments, workbookDrafts = [], policies = []] = await prisma.$transaction([
    prisma.reportingExpectation.findMany({ where: scope, orderBy: { subjectUserId: "asc" }, take: 501 }),
    prisma.reportingSeries.findMany({ where: scope, orderBy: { subjectUserId: "asc" }, select: { id: true, subjectUserId: true, subjectName: true, draft: true, acceptedRevisionId: true, revisions: { orderBy: { version: "desc" }, take: 1, select: { id: true, submittedAt: true, reviews: { orderBy: { createdAt: "desc" }, take: 1, select: { action: true } } } } }, take: 501 }),
    prisma.reportingAssignment.findMany({ where: { organizationId: INITIAL_ORGANIZATION.id, cadence, validFrom: { lte: period.lastDate }, OR: [{ validTo: null }, { validTo: { gte: period.startDate } }], ...(subjectUserId ? { subjectUserId } : {}) }, orderBy: { id: "asc" }, take: 501 }),
    prisma.workdayReportDraft.findMany({ where: { cadence, periodStart: new Date(`${period.startDate}T00:00:00Z`),
      ...(subjectUserId ? { workbook: { userId: subjectUserId } } : {}) }, select: { id: true, version: true, workbook: { select: { userId: true, user: { select: { name: true } } } } },
      orderBy: { version: "desc" }, take: 501 }),
    prisma.reportingCalendarPolicy.findMany({ where: { organizationId: INITIAL_ORGANIZATION.id }, select: { config: true }, take: 100 }),
  ], { isolationLevel: "RepeatableRead" });
  if (expectations.length > 500 || series.length > 500 || assignments.length > 500 || workbookDrafts.length > 500) throw new Error("Reporting coverage requires a narrower person scope.");
  const assignmentInputs = assignments.map(item => ({ ...item, cadence: item.cadence as ReportCadence })) satisfies ExpectationAssignment[];
  // The original submission controls timing even when the latest revision is a later correction.
  const firstSubmissions = series.some(item => item.revisions.length) ? await prisma.reportingRevision.findMany({
    where: { seriesId: { in: series.filter(item => item.revisions.length).map(item => item.id) } },
    distinct: ["seriesId"], orderBy: [{ seriesId: "asc" }, { version: "asc" }],
    select: { seriesId: true, submittedAt: true }
  }) : [];
  const firstSubmission = new Map(firstSubmissions.map(item => [item.seriesId, item.submittedAt]));
  const personIds = [...new Set([...expectations.map(item => item.subjectUserId), ...series.map(item => item.subjectUserId), ...assignmentInputs.flatMap(item => [item.subjectUserId, item.reviewerUserId]), ...workbookDrafts.map(item => item.workbook.userId)])];
  const people = await prisma.user.findMany({ where: { id: { in: personIds } }, select: { id: true, name: true, isActive: true }, take: 1000 });
  const leave = await prisma.timeOffRequest.findMany({ where: { organizationId: INITIAL_ORGANIZATION.id, status: "APPROVED", requestType: { not: "PROTECTED_REFERRAL" }, requesterUserId: { in: people.map(person => person.id) }, startsAt: { lt: period.endsAt }, endsAt: { gt: period.startsAt } }, select: { requesterUserId: true, startsAt: true, endsAt: true, evidence: true }, take: 10001 });
  if (people.length > 999 || leave.length > 10000) throw new Error("Reporting coverage requires a narrower person scope.");
  const timeOff = leave.flatMap(request => storedTimeOffWindows(request).map(window => ({ ...window, requesterUserId: request.requesterUserId })));
  const projected = projectReportingExpectations(calendar, assignmentInputs, period.lastDate < reportBusinessDate(new Date(), calendar.timezone) ? people.map(person => ({ ...person, isActive: true })) : people, period.startDate, period.lastDate, timeOff).filter(item => item.cadence === cadence && item.periodStart === period.startDate);
  const expected = new Map(expectations.map(item => [item.subjectUserId, item]));
  const projectedRequired = new Map(projected.map(item => [item.subjectUserId, item]));
  const submitted = new Map(series.map(item => [item.subjectUserId, item]));
  const peopleById = new Map(people.map(person => [person.id, person]));
  const identities = [...new Set([...expected.keys(), ...projectedRequired.keys(), ...submitted.keys(), ...assignmentInputs.map(item => item.subjectUserId), ...workbookDrafts.map(item => item.workbook.userId)])].sort();
  const calendars = [calendar, draftReportCalendar, ...policies.map(item => parseReportingCalendar(item.config))];
  const rows: ReportingCoverageRow[] = identities.map(subjectUserId => {
    const obligation = expected.get(subjectUserId), report = submitted.get(subjectUserId), latest = report?.revisions[0];
    const dueAt = obligation?.dueAt?.toISOString() ?? projectedRequired.get(subjectUserId)?.dueAt ?? period.dueAt.toISOString();
    const overdueAt = reportingOverdueAt(new Date(dueAt), obligation?.calendarVersion ?? calendar.version, calendars);
    const submittedAt = report ? firstSubmission.get(report.id) : undefined;
    const submittedLate = Boolean(submittedAt && overdueAt && submittedAt > overdueAt);
    const fullDayLeave = timeOff.some(leave => leave.requesterUserId === subjectUserId && leave.startsAt <= period.startsAt && leave.endsAt >= period.endsAt);
    const disposition = obligation?.disposition ?? (fullDayLeave || !projectedRequired.has(subjectUserId) ? "NOT_REQUIRED" : "REQUIRED");
    const workbookDraft = workbookDrafts.find(item => item.workbook.userId === subjectUserId);
    const draft = (Boolean(report?.draft) || Boolean(workbookDraft)) && !latest;
    const reportState = latest ? "SUBMITTED" : draft ? "DRAFT" : disposition !== "REQUIRED" ? "NOT_REQUIRED" : new Date() < new Date(dueAt) ? "NOT_YET_DUE" : "NOT_SUBMITTED";
    return { reportState, draft, dueAt, overdueAt: overdueAt?.toISOString() ?? null, submittedLate, revisionId: latest?.id ?? (workbookDraft ? `workbook:${workbookDraft.id}` : null), subjectUserId, subject: report?.subjectName ?? projectedRequired.get(subjectUserId)?.subject ?? peopleById.get(subjectUserId)?.name ?? workbookDraft?.workbook.user.name ?? "Former staff", disposition, submitted: Boolean(latest), approved: Boolean(report?.acceptedRevisionId), correctionPending: Boolean(report?.acceptedRevisionId && latest && latest.id !== report.acceptedRevisionId), needsRevision: latest?.reviews[0]?.action === "RETURN" };
  });
  return { periodStart: period.startDate, periodEnd: period.endDate, cadence, calendarVersion: period.calendarVersion, quality: "PARTIAL" as const, limitation: "Reporting assignment coverage with saved expectation overrides. Optional reports do not enter required rates. An accepted report remains approved while its correction is pending. Workbook drafts are visible as drafts and never count as submissions. Legacy-only submissions without a canonical series are excluded; departmental performance and historical ownership are not inferred.", rows, summary: summarizeReportingCoverage(rows) };
}
