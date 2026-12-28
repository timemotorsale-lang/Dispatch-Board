import { beforeEach, describe, expect, it, vi } from "vitest";
import { listRepairOrders, getRepairOrderDetail, getRepairOrderCreateOptions } from "@/server/repair-order/service";
import { getAppointmentReadModelById } from "@/server/services/appointment-read-service";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { prisma } from "@/server/db/client";
import RepairOrderPage from "@/app/(app)/vehicles/repair-orders/page";

vi.mock("@/server/auth/current-user", () => ({ requireCurrentUser: vi.fn(async () => ({ id: "advisor" })) }));
vi.mock("@/server/auth/navigation", () => ({ getWorkspaceKey: () => "ADVISOR" }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, redirect: (href: string) => { throw new Error(`REDIRECT:${href}`); } }));
vi.mock("@/features/inventory/service-intake-workspace", () => ({ ServiceIntakeWorkspace: () => null }));
vi.mock("@/features/inventory/repair-order-core-workspace", () => ({ RepairOrderCoreWorkspace: () => null }));
vi.mock("@/server/repair-order/service", () => ({ listRepairOrders: vi.fn(async () => ({ items: [], total: 0 })), getRepairOrderDetail: vi.fn(async () => ({ origin: "CUSTOMER_REPAIR", customerId: "customer", vehicleId: "vehicle", locationId: "store" })), getRepairOrderCreateOptions: vi.fn(async () => ({ customers: [{ id: "customer" }], vehicles: [{ id: "vehicle" }], locations: [{ id: "store" }] })) }));

vi.mock("@/server/services/appointment-read-service", () => ({ getAppointmentReadModelById: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { serviceVisit: { findFirst: vi.fn() } } }));

describe("CRM repair intake page", () => {
  beforeEach(() => vi.clearAllMocks());
  it("passes authorized shared context to intake rather than creating an RO on navigation", async () => {
    const page = await RepairOrderPage({ searchParams: Promise.resolve({ intakeSource: "WALK_IN", customerId: "customer", vehicleId: "vehicle", concernSummary: "Inspect brakes", returnTo: "/crm-next/deals/start?draftId=draft" }) });
    expect(page.props).toMatchObject({ initialCustomerId: "customer", initialVehicleId: "vehicle", initialConcernSummary: "Inspect brakes", initialVehicleRelationship: "CUSTOMER_VEHICLE", returnTo: "/crm-next/deals/start?draftId=draft" });
  });
  it("keeps explicit customer intake open even when search finds a single RO", async () => {
    vi.mocked(listRepairOrders).mockResolvedValueOnce({ total: 1, items: [{ id: "ro", vehicle: { id: "vehicle" } }] } as never);
    const page = await RepairOrderPage({ searchParams: Promise.resolve({ intakeSource: "WALK_IN", search: "existing VIN" }) });
    expect(page.props).toMatchObject({ initialArrivalQuery: "existing VIN" });
  });
  it("retains verified customer, vehicle and location from a prior repair order", async () => {
    const result = await RepairOrderPage({ searchParams: Promise.resolve({ intakeSource: "WALK_IN", fromOrderId: "ro" }) });
    expect(getRepairOrderDetail).toHaveBeenCalledWith({ id: "advisor" }, "ro");
    expect(result.props).toMatchObject({ initialCustomerId: "customer", initialVehicleId: "vehicle", initialLocationId: "store" });
  });
  it.each([{ customerId: "foreign", vehicleId: "vehicle" }, { customerId: "customer", vehicleId: "foreign" }])("rejects unavailable canonical identities", async context => {
    await expect(RepairOrderPage({ searchParams: Promise.resolve({ ...context, intakeSource: "WALK_IN" }) })).rejects.toThrow("NOT_FOUND");
  });
});

const appointment = { id: "appointment-exact", appointmentNumber: "APT-001", organizationId: INITIAL_ORGANIZATION.id, locationId: "store", purposeCode: "SERVICE_REPAIR", title: "Service appointment", reason: "Inspect braking vibration", startsAt: "2026-12-27T13:00:00Z", bookingStatus: "SCHEDULED", attendanceStatus: "EXPECTED", visibility: { dataAccessLevel: "LIMITED_DETAIL" }, participants: [{ isPrimary: true, participantType: "CUSTOMER", customerId: "customer" }], vehicles: [{ isPrimary: true, vehicleId: "vehicle" }] };
describe("appointment repair intake continuity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAppointmentReadModelById).mockResolvedValue(appointment as never);
    vi.mocked(prisma.serviceVisit.findFirst).mockResolvedValue(null);
    vi.mocked(getRepairOrderCreateOptions).mockResolvedValue({ customers: [{ id: "customer" }, { id: "other" }], vehicles: [{ id: "vehicle" }, { id: "other" }], locations: [{ id: "store" }], repairOrders: [], inventoryUnits: [] } as never);
  });
  it("uses exact appointment identity even when absent from general appointment options", async () => {
    const page = await RepairOrderPage({ searchParams: Promise.resolve({ intakeSource: "APPOINTMENT", appointmentId: appointment.id, customerId: "wrong", vehicleId: "wrong" }) });
    expect(page.props).toMatchObject({ initialAppointmentId: appointment.id, initialCustomerId: "customer", initialVehicleId: "vehicle", initialLocationId: "store", initialConcernSummary: "Inspect braking vibration" });
    expect(page.props.options.customers).toEqual([{ id: "customer" }]);
  });
  it("does not disclose schedule-summary appointment identity", async () => {
    vi.mocked(getAppointmentReadModelById).mockResolvedValueOnce({ ...appointment, visibility: { dataAccessLevel: "SCHEDULE_SUMMARY" } } as never);
    const page = await RepairOrderPage({ searchParams: Promise.resolve({ intakeSource: "APPOINTMENT", appointmentId: appointment.id }) });
    expect(page.props.initialCustomerId).toBeUndefined();
    expect(prisma.serviceVisit.findFirst).not.toHaveBeenCalled();
  });
  it("returns to the originating workspace when opening the linked RO", async () => {
    vi.mocked(prisma.serviceVisit.findFirst).mockResolvedValueOnce({ repairOrder: { id: "ro-linked" } } as never);
    vi.mocked(getRepairOrderDetail).mockResolvedValueOnce({ id: "ro-linked" } as never);
    await expect(RepairOrderPage({ searchParams: Promise.resolve({ intakeSource: "APPOINTMENT", appointmentId: appointment.id, returnTo: "/appointments?view=calendar" }) })).rejects.toThrow("REDIRECT:/vehicles/repair-workbench?repairOrderId=ro-linked&returnTo=%2Fappointments%3Fview%3Dcalendar");
  });
});
