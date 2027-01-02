import { beforeEach, describe, expect, it, vi } from "vitest";
import { groupRetailWork, type RetailWorkRow } from "@/features/retail-dms/home-model";
import { readRetailHome, retailDay, searchRetailHome } from "@/server/retail-dms/home";

const m = vi.hoisted(() => ({
  membership: vi.fn(), appointments: vi.fn(), today: vi.fn(), followups: vi.fn(),
  inventory: vi.fn(), customer: vi.fn(), deals: vi.fn(), shared: vi.fn(), crm: vi.fn(), customerScope: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: {
  userLocationAccess: { findFirst: m.membership },
  customer: { findMany: m.customer },
  $transaction: (run: (db: unknown) => unknown) => run({ dealDeskDraft: { findMany: m.deals } }),
} }));
vi.mock("@/server/retail-dms/today", () => ({ readRetailToday: m.today }));
vi.mock("@/server/retail-dms/dispatch-follow-ups", () => ({ readRetailDispatchFollowUps: m.followups }));
vi.mock("@/server/services/appointment-read-service", () => ({ listAppointmentReadModels: m.appointments }));
vi.mock("@/server/inventory-unit/service", () => ({ listInventoryUnits: m.inventory }));
vi.mock("@/server/crm-next/access", () => ({ resolveCrmNextAccess: m.crm }));
vi.mock("@/server/policies/unified-crm-customer-read", () => ({ evaluateUnifiedCrmCustomerReadPolicy: m.customerScope }));
vi.mock("@/server/retail-dms/shared-cash-terms", () => ({ getRetailSharedCashDraftIds: m.shared }));

const actor = { id: "staff", name: "Staff", email: "staff@example.test", isActive: true,
  roles: ["Salesperson"], duties: { all: [], direct: [], roleDefaults: [] } };
const scope = { userId: actor.id, organizationId: "org", locationId: "store-a" };
const fulfilled = <T,>(value: T) => ({ status: "fulfilled", value });
const at = new Date("2026-12-11T16:00:00Z");
const delivery = (owner: string, locationId = scope.locationId) => ({
  id: owner, owner: { id: owner }, organizationId: scope.organizationId, locationId,
  appointmentNumber: "APT-" + owner, startsAt: at.toISOString(), bookingStatus: "SCHEDULED", purposeCode: "APT-VEHICLE-DELIVERY",
});

const day = "2026-12-11";
const row = (id: string, date: string, scheduledDay?: string): RetailWorkRow => ({
  id, date, scheduledDay, title: id, timeLabel: "", href: "/retail", action: "Open",
});

describe("compact Retail DMS worklist", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.membership.mockResolvedValue({ canViewSchedule: true });
    m.appointments.mockResolvedValue([]);
    m.today.mockResolvedValue({ actions: fulfilled([]), shared: fulfilled(null), decisions: fulfilled(null) });
    m.followups.mockResolvedValue(null);
    m.inventory.mockResolvedValue({ items: [] });
    m.customer.mockResolvedValue([]);
    m.deals.mockResolvedValue([]);
    m.shared.mockResolvedValue([]);
    m.crm.mockReturnValue({ allowed: true });
    m.customerScope.mockReturnValue({ recordScope: { kind: "OWNER", ownerUserId: actor.id } });
  });

  it("shows mine by default and only adds permitted store appointments", async () => {
    m.appointments.mockResolvedValue({ appointments: [delivery(actor.id), delivery("other"), delivery("elsewhere", "store-b")] });
    const mine = await readRetailHome(actor, scope, false, at);
    expect(mine.rows.map(item => item.id)).toEqual(["appointment:staff"]);
    expect(mine.rows[0]).toMatchObject({ action: "Open delivery appointment", href: "/appointments?view=board&appointment=APT-staff&localDate=2026-12-11" });
    expect((await readRetailHome(actor, scope, true, at)).rows.map(item => item.id)).toEqual(["appointment:staff", "appointment:other"]);
    m.membership.mockResolvedValue({ canViewSchedule: false });
    const requested = await readRetailHome(actor, scope, true, at);
    expect(requested.store).toBe(false);
    expect(requested.rows.map(item => item.id)).toEqual(["appointment:staff"]);
  });

  it("searches only the scoped inventory, customer, and visible deal records", async () => {
    m.shared.mockResolvedValue(["shared"]);
    await searchRetailHome(actor, scope, "Deal #42", true);
    expect(m.inventory).toHaveBeenCalledWith(actor, { query: "Deal #42", locationId: "store-a", pageSize: 8 });
    expect(m.customer).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organizationId: "org", ownerUserId: "staff", archivedAt: null }) }));
    expect(m.deals).toHaveBeenCalledWith(expect.objectContaining({ where: {
      AND: [expect.objectContaining({ OR: [{ ownerUserId: "staff" }, { pathway: "retail-sale", id: { in: ["shared"] } }],
        continuity: { is: { organizationId: "org", inventoryUnit: { is: { organizationId: "org", locationId: "store-a" } } } } }),
      { OR: expect.arrayContaining([{ dealNumber: 42 }]) }],
    } }));
  });

  it("does not query sources without permission and reports a partial read failure", async () => {
    m.crm.mockReturnValue({ allowed: false });
    await searchRetailHome(actor, scope, "stock", false);
    expect(m.inventory).not.toHaveBeenCalled();
    expect(m.deals).not.toHaveBeenCalled();
    expect(m.customer).not.toHaveBeenCalled();
    m.inventory.mockRejectedValue(new Error("database temporarily unavailable"));
    expect(await searchRetailHome(actor, scope, "stock", true)).toEqual({ groups: [], incomplete: true });
  });

  it("uses Chicago business dates and sorts real times, even after UTC midnight", () => {
    const bounds = retailDay(new Date("2026-12-12T02:30:00Z"));
    expect(bounds.label).toBe(day);
    expect(new Date(bounds.windowStart).toISOString()).toBe("2026-12-11T06:00:00.000Z");
    expect(new Date(bounds.windowEnd).toISOString()).toBe("2026-12-12T06:00:00.000Z");
    const evening = row("evening", "2026-12-12T01:00:00Z", day);
    const morning = row("morning", "2026-12-11T15:00:00Z", day);
    expect(groupRetailWork([evening, morning], day, ["evening"])[0].rows).toEqual([morning, evening]);
  });

  it("keeps a record in one group and only shows currently visible recents", () => {
    const today = row("due", "2026-12-11T16:00:00Z", day);
    const recent = row("recent", "2026-12-10T18:00:00Z");
    const progress = row("other", "2026-12-11T17:00:00Z");
    const grouped = groupRetailWork([today, progress, recent, recent], day, ["unknown", "recent", "due", "recent"]);
    expect(grouped.map(group => group.rows.map(item => item.id))).toEqual([["due"], ["other"], ["recent"]]);
  });

  it("links owned financing and supported product paths to exact sections, but keeps a pending unwind in review", async () => {
    const draft = { number: 42, buyer: "Buyer", vehicle: "Vehicle", owner: "Staff", updatedAt: at, termsError: "" };
    m.today.mockResolvedValue({ actions: fulfilled([
      { ...draft, id: "loan", pathway: "bhph", pending: false },
      { ...draft, id: "pending", pathway: "finance", pending: true, unwindPending: true },
      { ...draft, id: "outside 42", pathway: "outside-finance-one-pay", pending: false },
      { ...draft, id: "direct", pathway: "finance", pending: false },
      { ...draft, id: "cash", pathway: "retail-sale", pending: false },
      { ...draft, id: "lease", pathway: "lease-to-own", pending: false },
      { ...draft, id: "wholesale", pathway: "wholesale", pending: false },
      { ...draft, id: "pending-outside", pathway: "outside-finance-one-pay", pending: true },
      { ...draft, id: "pending-bhph", pathway: "bhph", pending: true },
      { ...draft, id: "unwind", pathway: "bhph", pending: false, unwindPending: true },
    ]), shared: fulfilled(null), decisions: fulfilled(null) });
    const { rows } = await readRetailHome(actor, scope, false, at, "financing");
    expect(rows[0]).toMatchObject({ href: "/crm-next/deals/start?draftId=loan&section=terms", recordHref: "/retail/deals/loan",
      productsHref: "/crm-next/deals/start?draftId=loan&section=terms&focus=products", finance: true });
    expect(rows[1]).toMatchObject({ href: "/retail/deals/pending", attention: true, next: "Review the pending unwind" });
    const outside = rows.find(row => row.id === "deal:outside 42");
    expect(outside).toMatchObject({
      href: "/crm-next/deals/start?draftId=outside+42&section=terms",
      productsHref: "/crm-next/deals/start?draftId=outside+42&section=terms#outside-optional-products",
      finance: true,
    });
    for (const id of ["pending", "direct", "cash", "lease", "wholesale", "pending-outside", "pending-bhph", "unwind"]) {
      expect(rows.find(row => row.id === "deal:" + id)).toBeDefined();
      expect(rows.find(row => row.id === "deal:" + id)?.productsHref).toBeUndefined();
    }
    expect(groupRetailWork(rows, day, ["deal:pending"])[0].rows.map(row => row.id)).toEqual(["deal:pending", "deal:pending-outside", "deal:pending-bhph"]);
  });
});
