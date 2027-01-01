import type { AuthenticatedUser } from "@/server/auth/store";
import { getLocationLocalDate, locationLocalDateMinuteToInstant } from "@/server/appointments/location-time-service";
import { listAppointmentReadModels } from "@/server/services/appointment-read-service";
import { canUseOwnDeals, canUseStaffCalendar, canViewAppointmentSchedule } from "@/server/policies/access";
import { evaluateUnifiedCrmCustomerReadPolicy } from "@/server/policies/unified-crm-customer-read";
import { resolveCrmNextAccess } from "@/server/crm-next/access";
import { listInventoryUnits } from "@/server/inventory-unit/service";
import { prisma } from "@/server/db/client";
import type { RetailWorkRow } from "@/features/retail-dms/home-model";
import { readRetailDispatchFollowUps } from "./dispatch-follow-ups";
import { readRetailToday, type RetailWorkArea } from "./today";
import { getRetailSharedCashDraftIds } from "./shared-cash-terms";
import { retailVisibleDraftWhere, type RetailScope } from "./workbench-scope";
import { RETAIL_FINANCE_PATHWAYS, retailDealEditor, retailProductEditor } from "@/features/retail-dms/routes";

const timezone = "America/Chicago";
const clock = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
const shortDate = new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric" });
const appointmentTitles: Record<string, string> = {
  "APT-VEHICLE-DELIVERY": "Delivery appointment",
  "APT-TEST-DRIVE": "Test drive",
  "APT-SALES-CONSULT": "Sales appointment",
};

export function retailDay(now: Date) {
  const label = getLocationLocalDate(now, timezone);
  const next = new Date(Date.parse(label + "T12:00:00Z") + 86_400_000).toISOString().slice(0, 10);
  const at = (localDate: string) => locationLocalDateMinuteToInstant({ localDate, minuteOfDay: 0, timezone });
  return { label, windowStart: at(label), windowEnd: at(next) };
}

export async function readRetailCalendarAccess(actor: AuthenticatedUser, scope: RetailScope, today: string) {
  if (!canUseStaffCalendar(actor)) return null;
  const date = new Date(today + "T00:00:00Z");
  return prisma.userLocationAccess.findFirst({
    where: { userId: actor.id, locationId: scope.locationId, location: { organizationId: scope.organizationId },
      validFrom: { lte: date }, OR: [{ validTo: null }, { validTo: { gte: date } }] },
    select: { canViewSchedule: true, canOwnAppointments: true, canManageAppointments: true, canParticipate: true, canViewLimitedData: true },
  });
}

export async function readRetailHome(actor: AuthenticatedUser, scope: RetailScope, storeRequested: boolean, now = new Date(), area?: RetailWorkArea) {
  const day = retailDay(now);
  const calendar = await readRetailCalendarAccess(actor, scope, day.label).catch(() => null);
  const storeCalendar = canViewAppointmentSchedule({ actor, locationAccess: calendar });
  const [todayResult, appointmentResult, followUpResult] = await Promise.allSettled([
    readRetailToday(actor, area),
    calendar && !area ? listAppointmentReadModels(actor, { ...day, locationId: scope.locationId }, undefined, now) : null,
    area ? null : readRetailDispatchFollowUps(actor),
  ]);
  const today = todayResult.status === "fulfilled" ? todayResult.value : null;
  const shared = today?.shared.status === "fulfilled" ? today.shared.value : null;
  const canSeeStore = storeCalendar || Boolean(shared);
  const store = storeRequested && canSeeStore;
  const rows: RetailWorkRow[] = [];
  const scheduledDate = (at: Date) => ({ date: at.toISOString(), scheduledDay: getLocationLocalDate(at, timezone) });
  const dateLabel = (at: Date) => getLocationLocalDate(at, timezone) === day.label ? "Updated today" : "Updated " + shortDate.format(at);

  if (appointmentResult.status === "fulfilled") for (const entry of appointmentResult.value?.appointments ?? []) {
    const title = appointmentTitles[entry.purposeCode || ""];
    if (!title || entry.locationId !== scope.locationId || entry.organizationId !== scope.organizationId || !entry.startsAt || entry.bookingStatus !== "SCHEDULED" || entry.attendanceStatus === "NO_SHOW" || entry.confirmationStatus === "DECLINED" ||
        (!store || !storeCalendar) && entry.owner?.id !== actor.id) continue;
    const at = new Date(entry.startsAt);
    if (getLocationLocalDate(at, timezone) !== day.label) continue;
    rows.push({ id: "appointment:" + entry.id, title,
      context: entry.customer?.displayName || entry.appointmentNumber, owner: entry.owner?.name,
      ...scheduledDate(at), timeLabel: clock.format(at),
      action: title === "Delivery appointment" ? "Open delivery appointment" : "Open appointment",
      href: "/appointments?" + new URLSearchParams({ view: "board", appointment: entry.appointmentNumber, localDate: day.label }),
    });
  }

  if (followUpResult.status === "fulfilled") for (const task of followUpResult.value?.tasks ?? []) {
    rows.push({ id: "task:" + task.id, title: task.title, owner: actor.name, ...scheduledDate(task.dueAt),
      timeLabel: getLocationLocalDate(task.dueAt, timezone) === day.label ? "Due " + clock.format(task.dueAt) : "Due " + shortDate.format(task.dueAt),
      action: "Open follow-up", href: "/tasks/" + encodeURIComponent(task.id) });
  }
  if (today?.actions.status === "fulfilled") for (const deal of today.actions.value ?? []) {
    const finance = Object.hasOwn(RETAIL_FINANCE_PATHWAYS, deal.pathway);
    const editable = !deal.pending && ["retail-sale", "lease-to-own", "wholesale", ...Object.keys(RETAIL_FINANCE_PATHWAYS)].includes(deal.pathway);
    const productsHref = editable && !deal.unwindPending ? retailProductEditor(deal.id, deal.pathway) : undefined;
    const next = deal.unwindPending ? "Review the pending unwind" : deal.pending ? "Review the pending deal" : deal.termsError || (finance ? "Continue saved financing terms" : "Continue the saved transaction");
    rows.push({ id: "deal:" + deal.id, title: "Deal #" + deal.number, context: [deal.buyer, deal.vehicle].filter(Boolean).join(" · "), owner: deal.owner,
      date: deal.updatedAt.toISOString(), timeLabel: dateLabel(deal.updatedAt), next, attention: Boolean(deal.pending || deal.termsError), finance,
      action: !editable ? "Open workbench" : deal.termsError ? "Review terms" : finance ? "Review financing" : "Desk deal",
      href: editable ? retailDealEditor(deal.id) : dealHref(deal.id), recordHref: dealHref(deal.id),
      ...(productsHref ? { productsHref } : {}) });
  }
  if (store) for (const deal of shared ?? []) {
    rows.push({ id: "deal:" + deal.id, title: "Deal #" + deal.dealNumber, context: [deal.customerName, deal.vehicleReference].filter(Boolean).join(" · "),
      date: deal.updatedAt.toISOString(), owner: deal.owner, timeLabel: dateLabel(deal.updatedAt), next: "Review the shared cash worksheet", action: "Review cash terms", href: dealHref(deal.id) + "#cash-terms", recordHref: dealHref(deal.id) });
  }
  if (today?.decisions.status === "fulfilled") for (const decision of today.decisions.value ?? []) {
    const at = new Date(decision.expiresAt);
    rows.push({ id: "approval:" + decision.id, title: "Sale authorization", context: "Stock " + decision.stock,
      ...scheduledDate(at), timeLabel: "Expires " + (getLocationLocalDate(at, timezone) === day.label ? clock.format(at) : shortDate.format(at)),
      action: "Review authorization", href: "/vehicles/retail-completion?completionId=" + encodeURIComponent(decision.id) });
  }
  return { rows, store, canSeeStore, date: day.label, calendar, incomplete:
    [todayResult, appointmentResult, followUpResult, today?.actions, today?.shared, today?.decisions].some(result => result?.status === "rejected") };
}

const dealHref = (id: string) => "/retail/deals/" + encodeURIComponent(id);
export type RetailSearchResult = { id: string; title: string; details: string; href: string };

export async function searchRetailHome(actor: AuthenticatedUser, scope: RetailScope, query: string, inventoryAllowed: boolean) {
  const q = query.trim().slice(0, 80);
  const customerPolicy = resolveCrmNextAccess(actor).allowed ? evaluateUnifiedCrmCustomerReadPolicy(actor).recordScope : null;
  const canSearchDeals = canUseOwnDeals(actor) && resolveCrmNextAccess(actor, { ownDeals: true }).allowed;
  if (q.length < 2) return { groups: [], incomplete: false };
  const number = /^(?:deal\s*)?#?(\d+)$/i.exec(q)?.[1];
  const dealNumber = number && Number(number) <= 2_147_483_647 ? Number(number) : null;
  const match = { contains: q, mode: "insensitive" as const };
  const searches = await Promise.allSettled([
    inventoryAllowed ? listInventoryUnits(actor, { query: q, locationId: scope.locationId, pageSize: 8 }).then(result => result.items.map(item => ({
      id: item.id, title: [item.vehicle.year, item.vehicle.make, item.vehicle.model].filter(Boolean).join(" ") || "Inventory vehicle",
      details: ["Stock " + item.inventoryNumber, item.lifecycleStage.toLowerCase().replaceAll("_", " ")].join(" · "),
      href: "/vehicles/inventory/units?" + new URLSearchParams({ layout: "detail", inventoryUnitId: item.id, locationId: scope.locationId }),
    }))) : [],
    canSearchDeals ? prisma.$transaction(async db => {
      const shared = await getRetailSharedCashDraftIds(actor, db);
      const records = await db.dealDeskDraft.findMany({
        where: { AND: [retailVisibleDraftWhere(scope, shared), { OR: [
          { customerName: match }, { vehicleReference: match }, ...(dealNumber === null ? [] : [{ dealNumber }]),
        ] }] },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 12,
        select: { id: true, dealNumber: true, customerId: true, customerName: true, vehicleReference: true,
          continuity: { select: { customerId: true, vehicleId: true, inventoryUnit: { select: { vehicleId: true } } } } },
      });
      return records.flatMap(item => item.continuity?.inventoryUnit && item.continuity.customerId === item.customerId &&
        item.continuity.vehicleId === item.continuity.inventoryUnit.vehicleId
        ? [{ id: item.id, title: "Deal #" + item.dealNumber, details: [item.customerName, item.vehicleReference].filter(Boolean).join(" · "), href: dealHref(item.id) }] : []);
    }, { isolationLevel: "RepeatableRead" }) : [],
    customerPolicy ? prisma.customer.findMany({
      where: { organizationId: scope.organizationId, archivedAt: null, mergedIntoCustomerId: null,
        ...(customerPolicy.kind === "OWNER" ? { ownerUserId: customerPolicy.ownerUserId } : {}),
        OR: [{ displayName: match }, { customerNumber: match }] },
      orderBy: [{ displayName: "asc" }, { id: "asc" }], take: 8,
      select: { id: true, displayName: true, customerNumber: true },
    }).then(items => items.map(item => ({ id: item.id, title: item.displayName, details: item.customerNumber,
      href: "/crm-next/customers/" + encodeURIComponent(item.id) }))) : [],
  ]);
  const labels = ["Vehicles", "Deals", "Customers"];
  return {
    groups: searches.flatMap((result, index) => result.status === "fulfilled" && result.value.length
      ? [{ label: labels[index], rows: result.value satisfies RetailSearchResult[] }] : []),
    incomplete: searches.some(result => result.status === "rejected"),
  };
}
