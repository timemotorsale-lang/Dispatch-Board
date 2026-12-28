"use client";

import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CalendarDays,
  CarFront,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  KeyRound,
  MessageSquareText,
  Plus,
  Search,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import Link from "next/link";
import compact from "@/features/inventory/operations-compact.module.css";
import { RepairOrderActions } from "./vehicle-work-actions";
import { intakeDraftMatchesConcern, serviceIntakeDraftStorageKey } from "./service-intake-draft";
import { repairLaborGuideHref, type RepairResume } from "@/lib/repair-resume";
import { repairReviewHref } from "@/lib/repair-workflow-review";
import { autobodyReturnHref, isAutobodyReturn } from "@/lib/autobody-estimating/navigation";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BackToServiceAdvisorWorkspace } from "@/features/advisor/advisor-return-link";
import { isSameRepairOrderConcern } from "@/server/repair-order/domain";
import type { VehicleDecode } from "@/server/vehicle-identification/nhtsa";
import { NhtsaComplaintPatterns, NhtsaPublicCatalogPanel, NhtsaSourceLabel, sourceCount } from "./nhtsa-intelligence-panel";
import type { NhtsaSafetyIntelligence } from "@/server/vehicle-identification/nhtsa-safety";

export type ServiceIntakeOptions = {
  appointments: Array<{ appointmentNumber: string; id: string; locationId: string; startsAt: string | null; title: string; participants: Array<{ customer: null | { customerNumber?: string; displayName: string; email?: string | null; id: string; phoneNumber?: string | null } }>; vehicles: Array<{ vehicle: { color?: string | null; id: string; licensePlate?: string | null; make: string | null; model: string | null; vehicleNumber: string; vin?: string | null; year: number | null } }> }>;
  customers: Array<{ customerNumber?: string; displayName: string; email?: string | null; id: string; phoneNumber?: string | null }>;
  inventoryUnits: Array<{ id: string; inventoryNumber: string; locationId: string; vehicle: ServiceIntakeOptions["vehicles"][number] }>;
  locations: Array<{ code?: string; id: string; name: string }>;
  repairOrders: Array<{ closedAt: string | null; customer: null | { id?: string; displayName: string }; locationId?: string; origin?: string; id: string; openedAt: string; operatingState: string; repairOrderNumber: string; serviceVisit: { concernSummary: string; arrivedAt?: string | null; sourceSnapshot?: unknown }; inventoryUnitId?: string | null; vendorWorks?: {id:string}[]; stage: string; vehicle: ServiceIntakeOptions["vehicles"][number]; version: number }>;
  repairVendors: Array<{ defaultLeadDays: number; id: string; name: string; vendorType: string }>;
  users: Array<{ email?: string; id: string; name: string; roles?: string[] }>;
  vehicles: Array<{ color?: string | null; id: string; licensePlate?: string | null; make: string | null; model: string | null; registryRelationships?: Array<{ relationshipType: string }>; specificationSnapshot?: unknown; stockNumber?: string | null; vehicleNumber: string; version?: number; vin?: string | null; year: number | null }>;
};

type VehicleRelationshipIntent = "CUSTOMER_VEHICLE" | "DEALERSHIP_INVENTORY" | "TRADE_ACQUISITION" | "OWNERSHIP_UNCONFIRMED";

type IntakeState = {
  arrivedAt: string;
  concernSummary: string;
  consentReference: string;
  consentStatus: "DOCUMENTED" | "NOT_REQUIRED" | "PENDING";
  consentedAt: string;
  customerId: string;
  executionPath: "INTERNAL_SHOP" | "OUTSIDE_VENDOR";
  frequency: string;
  intakeNotes: string;
  inventoryUnitId: string;
  keyTag: string;
  keysReceivedCount: number;
  locationId: string;
  nextAction: string;
  onset: string;
  ownerUserId: string;
  promisedAt: string;
  promiseNotes: string;
  targetAt: string;
  transportMode: string;
  urgency: string;
  vendorDirectFromSource: boolean;
  vendorExpectedReturnAt: string;
  vendorId: string;
  vendorScope: string;
  vendorSentFrom: string;
  vehicleRelationship: VehicleRelationshipIntent;
  vehicleId: string;
  warningIndicators: string;
};

type ServiceReadiness = {
  appointment: null | { appointmentNumber: string; attendanceStatus: string; endsAt: string | null; expectedVersion: number; id: string; owner: string | null; startsAt: string | null; timing: string; title: string };
  appointmentChoices?: { id: string; appointmentNumber: string; startsAt: string | null; title: string }[];
  alternatives: string[];
  canAcceptCustody: true;
  checks: Array<{ code: string; label: string; message: string; status: "PASS" | "REVIEW" | "WARNING" }>;
  confidence: "HIGH" | "LOW" | "MEDIUM";
  diagnosisOutlook: "CAPACITY_REVIEW" | "LIKELY_TODAY" | "SCHEDULED_WINDOW";
  expiresAt: string;
  facts: { activeBayCapacity: number; activeStaffCapacity: number; availableBayCapacity: number; availableStaffCapacity: number; matchedAppointmentCount: number; openRepairOrders: number; overdueRepairOrders: number; reservedBayCapacity: number; reservedStaffCapacity: number };
  generatedAt: string;
  policyVersion: string;
  promiseConfidence: "CONDITIONAL" | "DO_NOT_PROMISE" | "HIGH";
  recommendation: string;
  snapshotId: string;
  status: "ACCEPT_WITH_CONSTRAINTS" | "MANAGER_REVIEW" | "READY";
};

type VehicleIdentityPreview = {
  decode?: { decoded: VehicleDecode; provider: string; retrievedAt: string; warnings: string[] };
  decodeUnavailable?: { message: string } | null;
  identity: null | { validationSource: string; vin: string | null; vinState: string };
  potentialDuplicate: null | (ServiceIntakeOptions["vehicles"][number] & { stockNumber?: string | null });
};

type SelectedVehicleDetails = { decoded: VehicleDecode; provider: string; retrievedAt: string | null; source: "LIVE_DECODE" | "STORED_SNAPSHOT"; warnings: string[] };

export function isServiceIntakeCustomerDraftReady(input: {
  displayName?: string;
  email?: string;
  phoneNumber?: string;
}) {
  return Boolean(input.displayName?.trim() && (input.phoneNumber?.trim() || input.email?.trim()));
}

function record(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function detailsFromSnapshot(value: unknown): SelectedVehicleDetails | null {
  const snapshot = record(value);
  const specifications = record(snapshot.specifications);
  if (!Object.values(specifications).some((item) => item != null && item !== "")) return null;
  return {
    decoded: specifications as VehicleDecode,
    provider: typeof snapshot.provider === "string" ? snapshot.provider : "CANONICAL_SPECIFICATION_SNAPSHOT",
    retrievedAt: typeof snapshot.decodedAt === "string" ? snapshot.decodedAt : null,
    source: "STORED_SNAPSHOT",
    warnings: Array.isArray(snapshot.warnings) ? snapshot.warnings.filter((item): item is string => typeof item === "string") : [],
  };
}

const local = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const vehicleLabel = (vehicle: ServiceIntakeOptions["vehicles"][number]) =>
  `${[vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ") || "Vehicle"} · ${vehicle.vehicleNumber}`;

export { serviceIntakeDraftStorageKey } from "./service-intake-draft";
export const SERVICE_INTAKE_VEHICLE_CREATE_ENDPOINT = "/api/service-intake/vehicles";
export function serviceIntakeVehicleRelationshipEndpoint(vehicleId: string) {
  return `/api/service-intake/vehicles/${encodeURIComponent(vehicleId)}/relationship`;
}
const directTechnicianRoleNames = new Set(["Mechanic", "Technician"]);
const repairCapableRoleNames = new Set(["Mechanic", "Technician", "Vehicle Operations Lead"]);

function technicianOptions(users: ServiceIntakeOptions["users"]) {
  const assignmentRank = (user: ServiceIntakeOptions["users"][number]) => {
    if (user.roles?.some((role) => directTechnicianRoleNames.has(role))) return 0;
    if (user.roles?.some((role) => repairCapableRoleNames.has(role))) return 1;
    return 2;
  };
  return [...users].sort((left, right) => assignmentRank(left) - assignmentRank(right) || left.name.localeCompare(right.name));
}

function isRepairCapable(user: ServiceIntakeOptions["users"][number]) {
  return Boolean(user.roles?.some((role) => repairCapableRoleNames.has(role)));
}

function staffAssignmentLabel(user: ServiceIntakeOptions["users"][number]) {
  if (isRepairCapable(user)) return `${user.name} — Repair-capable`;
  return `${user.name} — ${user.roles?.[0] ?? "Staff"}`;
}

function buildInitial(options: ServiceIntakeOptions, initialTimestamp: string, initialVehicleId = "", initialVehicleRelationship: VehicleRelationshipIntent = "CUSTOMER_VEHICLE"): IntakeState {
  const now = new Date(initialTimestamp);
  const initialTechnician = technicianOptions(options.users)[0];
  const inventoryUnit = initialVehicleRelationship === "DEALERSHIP_INVENTORY" ? options.inventoryUnits.find(unit => unit.vehicle.id === initialVehicleId) : undefined;
  return {
    arrivedAt: local(now),
    concernSummary: "",
    consentReference: "",
    consentStatus: "PENDING",
    consentedAt: "",
    customerId: "",
    executionPath: "INTERNAL_SHOP",
    frequency: "",
    intakeNotes: "",
    inventoryUnitId: inventoryUnit?.id ?? "",
    keyTag: "",
    keysReceivedCount: 1,
    locationId: inventoryUnit?.locationId ?? options.locations[0]?.id ?? "",
    nextAction: "Complete intake review and prepare for digital vehicle inspection",
    onset: "",
    ownerUserId: initialTechnician?.id ?? "",
    promisedAt: "",
    promiseNotes: "",
    targetAt: local(new Date(now.getTime() + 2 * 60 * 60_000)),
    transportMode: "DROP_OFF",
    urgency: "STANDARD",
    vendorDirectFromSource: false,
    vendorExpectedReturnAt: local(new Date(now.getTime() + 3 * 24 * 60 * 60_000)),
    vendorId: "",
    vendorScope: "",
    vendorSentFrom: "Dealership",
    vehicleRelationship: initialVehicleRelationship,
    vehicleId: options.vehicles.some((vehicle) => vehicle.id === initialVehicleId) ? initialVehicleId : "",
    warningIndicators: "",
  };
}

export function buildServiceIntakeVehicleCommand(input: { acquisitionSource?: "AUCTION" | "CONSIGNMENT" | "DEALER_TRANSFER" | "DIRECT_PURCHASE" | "OTHER" | "TRADE"; color?: string; decoded?: VehicleDecode; description?: string; idempotencyKey: string; locationId: string; make: string; manualDecodeAcknowledged?: boolean; model: string; odometer: string; odometerUnit: "KILOMETERS" | "MILES"; relationship?: "CUSTOMER_VEHICLE" | "DEALERSHIP_INVENTORY"; vin: string; year: string }) {
  const dealershipInventory = input.relationship === "DEALERSHIP_INVENTORY";
  return {
    acquisitionSource: undefined,
    addMode: "QUICK",
    bodyClass: input.decoded?.bodyClass ?? "",
    cabType: input.decoded?.cabType ?? "",
    color: input.color?.trim() ?? "",
    description: input.description?.trim().slice(0, 240) || "Vehicle presented for customer service intake.",
    displacementLiters: input.decoded?.displacementLiters ?? "",
    doors: input.decoded?.doors ?? "",
    driveType: input.decoded?.driveType ?? "",
    engineConfiguration: input.decoded?.engineConfiguration ?? "",
    engineCylinders: input.decoded?.engineCylinders ?? "",
    fuelTypePrimary: input.decoded?.fuelTypePrimary ?? "",
    gvwr: input.decoded?.gvwr ?? "",
    idempotencyKey: input.idempotencyKey,
    locationId: input.locationId,
    make: input.make,
    manualDecodeAcknowledged: Boolean(input.manualDecodeAcknowledged),
    model: input.model,
    nonVinAttested: false,
    odometer: input.odometer,
    odometerUnit: input.odometerUnit,
    reasonCode: dealershipInventory ? "INVENTORY_RECON" : "SERVICE_REPAIR",
    relationship: dealershipInventory ? "DEALERSHIP_INVENTORY" : "CUSTOMER_VEHICLE",
    series: input.decoded?.series ?? "",
    transmissionStyle: input.decoded?.transmissionStyle ?? "",
    trim: input.decoded?.trim ?? "",
    vin: input.vin,
    whereabouts: "AT_DEALERSHIP",
    year: input.year,
  } as const;
}

function appendRepairOrderContext(href: string, repairOrderId: string) {
  const separator = href.includes("?") ? "&" : "?";
  return `${href}${separator}repairOrderId=${encodeURIComponent(repairOrderId)}`;
}

export function buildServiceIntakeCompletionLinks(repairOrderId: string, returnTo?: string) {
  const collisionReturn = isAutobodyReturn(returnTo) ? autobodyReturnHref(repairOrderId, new URL(returnTo!, "http://local.invalid").searchParams.get("draftId")) : null;
  const repairWorkbenchHref = `/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(repairOrderId)}`;
  const repairPlanningHref = `/vehicles/shop-planning?repairOrderId=${encodeURIComponent(repairOrderId)}${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ""}`;
  return {
    laborGuideHref: collisionReturn ?? `/diagnostics/labor-guide?repairOrderId=${encodeURIComponent(repairOrderId)}&returnLabel=${encodeURIComponent("Return to repair planning")}&returnTo=${encodeURIComponent(repairPlanningHref)}`,
    repairPlanningHref,
    repairWorkbenchHref,
    returnHref: collisionReturn ?? (returnTo ? appendRepairOrderContext(returnTo, repairOrderId) : "/vehicles/recon-repair-advisor"),
    shopDispatchHref: `/vehicles/shop-dispatch?repairOrderId=${encodeURIComponent(repairOrderId)}`,
  };
}

export function CustomerCheckInResult({ order, returnTo, onReturnToIntake }: {
  order: { id: string; repairOrderNumber: string; reused?: boolean; vendorRouted?: boolean; recordedConcern?: boolean };
  returnTo?: string;
  onReturnToIntake?: () => void;
}) {
  const workbench = repairReviewHref(order.id, undefined, { returnTo });
  const [next, setNext] = useState<(RepairResume & { estimateDraftId?: string; vendor?: boolean; needsDiagnosticAuthorization?: boolean }) | null>(null);
  const savedOrder = next?.id === order.id ? next : null;
  const authorizeNewVisit = !order.reused && (!savedOrder || (savedOrder.canAct && savedOrder.needsDiagnosticAuthorization));
  const resumeOrder = savedOrder?.canAct
    ? { ...savedOrder, action: order.reused ? "Review existing repair order"
      : savedOrder.stage === "authorization" && !savedOrder.vendor ? "Review repair authorization" : savedOrder.action }
    : savedOrder;
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/repair-orders/${encodeURIComponent(order.id)}/resume`, { signal: controller.signal })
      .then(async response => {
        if (response.ok) setNext(await response.json());
      }).catch(() => {});
    return () => controller.abort();
  }, [order.id]);

  return <section className={`service-intake-shell ${compact.checkInResult}`} aria-labelledby="check-in-result">
    <h1 id="check-in-result">{order.reused ? "Existing repair order found" : "Check-in saved"} · {order.repairOrderNumber}</h1>
    {order.reused && <p role="status">{order.recordedConcern ? "Additional concern saved for advisor review. No change to approved scope or custody." : "Existing order retained. No new concern, authorization or custody was recorded."}</p>}
    {order.vendorRouted && !order.reused && <p role="status">Outside vendor routing was recorded. Review the current vendor step on the repair order.</p>}
    <nav className="sic-success-actions" aria-label="Continue repair order">
      {authorizeNewVisit
        ? <Link className="primary" href={repairReviewHref(order.id, "authorization", { returnTo })}>Authorize diagnosis <ChevronRight /></Link>
        : resumeOrder
          ? <RepairOrderActions order={resumeOrder} returnTo={returnTo} showSummary={false} resume={!order.reused} />
          : <Link className="primary" href={workbench}>{order.reused ? "Review existing repair order" : "Open repair order"} <ChevronRight /></Link>}
      {savedOrder?.canAct && savedOrder.needsDiagnosticAuthorization && order.reused && (
        <Link className="pill" href={repairReviewHref(order.id, "authorization", { returnTo })}>Authorize diagnosis for saved concerns</Link>
      )}
      {savedOrder?.canAct && !savedOrder.needsDiagnosticAuthorization && savedOrder.stage !== "handoff" && <>
        {!savedOrder.vendor && (order.reused || savedOrder.stage !== "estimate") && (
          <Link className="pill" href={repairLaborGuideHref(order.id, workbench, savedOrder.estimateDraftId)}>{savedOrder.estimateDraftId ? "Resume estimate in Labor Guide" : "Open Labor Guide"}</Link>
        )}
        {(order.reused || savedOrder.stage !== "authorization" || savedOrder.vendor) && (
          <Link className="pill" href={repairReviewHref(order.id, "authorization", { returnTo })}>Review repair authorization</Link>
        )}
      </>}
      {order.reused && onReturnToIntake && <button type="button" onClick={onReturnToIntake}>Return to intake details</button>}
      {returnTo && <Link href={buildServiceIntakeCompletionLinks(order.id, returnTo).returnHref}>Return to source workspace</Link>}
    </nav>
  </section>;
}

function mergeById<T extends { id: string }>(current: T[], saved: T[] = []) {
  return [...current, ...saved.filter((item) => !current.some((record) => record.id === item.id))];
}

function isActualArrivalTime(value: string) {
  const arrivalTime = Date.parse(value);
  return Number.isFinite(arrivalTime) && arrivalTime <= Date.now() + 5 * 60_000;
}

export function ServiceIntakeWorkspace({ currentUserId, initialAppointmentId, initialAppointmentNumber, initialArrivalQuery = "", initialCustomerId = "", initialLocationId, initialConcernSummary = "", initialTimestamp, initialVehicleId = "", initialVehicleRelationship = "CUSTOMER_VEHICLE", earlyReconPath, earlyReconOrderId, options, returnTo, showAdvisorReturn = false, reviewWorkbench = false, sourceHandoff }: { reviewWorkbench?: boolean; currentUserId?: string; initialAppointmentId?: string; initialAppointmentNumber?: string; initialArrivalQuery?: string; initialCustomerId?: string; initialLocationId?: string; initialConcernSummary?: string; initialTimestamp: string; initialVehicleId?: string; initialVehicleRelationship?: VehicleRelationshipIntent; earlyReconPath?: IntakeState["executionPath"]; earlyReconOrderId?: string; options: ServiceIntakeOptions; returnTo?: string; showAdvisorReturn?: boolean; sourceHandoff?: { taskId: string; requestToken: string; title: string } }) {
  const serviceIntakeDraftKey = serviceIntakeDraftStorageKey(currentUserId, initialCustomerId, initialVehicleId, initialVehicleRelationship, returnTo, earlyReconPath, sourceHandoff?.requestToken, ...(initialAppointmentId ? [initialAppointmentId] : []));
  const formRef = useRef<HTMLFormElement>(null);
  const concernRef = useRef<HTMLTextAreaElement>(null);
  const repairOrderDecisionRef = useRef<HTMLElement>(null);
  const arrivalSearchRef = useRef<HTMLInputElement>(null);
  const vehicleIdentityRequest = useRef<{ vin: string } | null>(null);
  const vehicleAddSectionRef = useRef<HTMLElement>(null);
  const inventoryUnitSectionRef = useRef<HTMLElement>(null);
  const [form, setForm] = useState<IntakeState>(() => {
    const customerId = initialVehicleRelationship === "CUSTOMER_VEHICLE" && options.customers.some(customer => customer.id === initialCustomerId) ? initialCustomerId : "";
    const initial = buildInitial(options, initialTimestamp, initialVehicleId, initialVehicleRelationship);
    return {
      ...initial, customerId, locationId: options.locations.some(location => location.id === initialLocationId) ? initialLocationId! : initial.locationId,
      concernSummary: sourceHandoff || initialVehicleRelationship === "DEALERSHIP_INVENTORY" || customerId ? initialConcernSummary.trim().slice(0, 2000) : "",
      ...(earlyReconPath ? { executionPath: earlyReconPath, keysReceivedCount: 0, transportMode: "INTERNAL_TRANSPORT", ownerUserId: (earlyReconPath === "OUTSIDE_VENDOR" && options.users.some(user => user.id === currentUserId) ? currentUserId : initial.ownerUserId) ?? "" } : {})
    };
  });
  const [arrivalQuery, setArrivalQuery] = useState(initialArrivalQuery);
  const [arrivalMode, setArrivalMode] = useState<"recent" | "search" | "today">("search");
  const [customerRecords, setCustomerRecords] = useState(options.customers);
  const [vehicleRecords, setVehicleRecords] = useState(options.vehicles);
  const [repairOrderRecords, setRepairOrderRecords] = useState(options.repairOrders);
  const [handoffAppointmentId, setHandoffAppointmentId] = useState(initialAppointmentId ?? "");
  const [appointmentArrivalConfirmed, setAppointmentArrivalConfirmed] = useState(false);
  const [drawer, setDrawer] = useState<"customer" | null>(null);
  const [newCustomer, setNewCustomer] = useState({ address: "", displayName: "", email: "", phoneNumber: "", preferredContactMethod: "PHONE" });
  const [customerDrawerMessage, setCustomerDrawerMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [earlyArrivalConfirmed, setEarlyArrivalConfirmed] = useState(false);
  const [pendingVendorOrderId, setPendingVendorOrderId] = useState(earlyReconOrderId);
  const [notice, setNotice] = useState("");
  const [draftFeedback, setDraftFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const [checkInError, setCheckInError] = useState("");
  const concernSubmission = useRef<{ signature: string; key: string } | null>(null);
  const [created, setCreated] = useState<{ id: string; repairOrderNumber: string; reused?: boolean; vendorRouted?: boolean; recordedConcern?: boolean } | null>(null);
  const [newRepairOrderConfirmed, setNewRepairOrderConfirmed] = useState(false);
  const [readiness, setReadiness] = useState<ServiceReadiness | null>(null);
  const [readinessError, setReadinessError] = useState("");
  const [readinessLoading, setReadinessLoading] = useState(false);
  const [vehicleAddOpen, setVehicleAddOpen] = useState(false);
  const [vehicleIdentityPreview, setVehicleIdentityPreview] = useState<VehicleIdentityPreview | null>(null);
  const [vehicleIdentityConfirmed, setVehicleIdentityConfirmed] = useState(false);
  const [vehicleOdometer, setVehicleOdometer] = useState("");
  const [vehicleOdometerUnit, setVehicleOdometerUnit] = useState<"KILOMETERS" | "MILES">("MILES");
  const [vehicleQuickDetails, setVehicleQuickDetails] = useState({ color: "", make: "", model: "", year: "" });
  const [vehicleColorDraft, setVehicleColorDraft] = useState("");
  const [vehicleColorBusy, setVehicleColorBusy] = useState(false);
  const [vehicleIdentityBusy, setVehicleIdentityBusy] = useState(false);
  const [selectedVehicleDetails, setSelectedVehicleDetails] = useState<SelectedVehicleDetails | null>(null);
  const [selectedVehicleDetailsError, setSelectedVehicleDetailsError] = useState("");
  const [selectedVehicleDetailsLoading, setSelectedVehicleDetailsLoading] = useState(false);
  const [rawSafetyIntelligence, setSafetyIntelligence] = useState<NhtsaSafetyIntelligence | null>(null);
  const safetyRequest = useRef(0);
  const detailRequest = useRef(0);
  const [safetyIntelligenceError, setSafetyIntelligenceError] = useState("");
  const [safetyIntelligenceLoading, setSafetyIntelligenceLoading] = useState(false);
  const [inventoryUnitRecords, setInventoryUnitRecords] = useState(options.inventoryUnits);
  const [repairVendorRecords, setRepairVendorRecords] = useState(options.repairVendors ?? []);
  const [newRepairVendor, setNewRepairVendor] = useState({ defaultLeadDays: 3, name: "", vendorType: "BODY_SHOP" });
  const [vendorBusy, setVendorBusy] = useState(false);
  const [vendorCreateOpen, setVendorCreateOpen] = useState(false);

  const normalizedArrivalVin = arrivalQuery.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const arrivalQueryIsVin = /^[A-HJ-NPR-Z0-9]{17}$/.test(normalizedArrivalVin);
  const localVinMatch = arrivalQueryIsVin ? vehicleRecords.find((vehicle) => vehicle.vin?.toUpperCase().replace(/[^A-Z0-9]/g, "") === normalizedArrivalVin) : undefined;

  const arrivalMatches = useMemo(() => {
    const query = arrivalQuery.trim().toLocaleLowerCase();
    const contains = (value: unknown) => String(value ?? "").toLocaleLowerCase().includes(query);
    if (!query && arrivalMode === "today") {
      const today = new Date().toDateString();
      return { appointments: options.appointments.filter((appointment) => appointment.startsAt && new Date(appointment.startsAt).toDateString() === today).slice(0, 8), customers: [], inventoryUnits: [], repairOrders: [], vehicles: [] };
    }
    if (!query && arrivalMode === "recent") return { appointments: [], customers: customerRecords.slice(0, 8), inventoryUnits: [], repairOrders: [], vehicles: [] };
    if (!query) return { appointments: [], customers: [], inventoryUnits: [], repairOrders: [], vehicles: [] };
    return {
      appointments: options.appointments.filter((appointment) => contains(appointment.appointmentNumber) || contains(appointment.title) || contains(appointment.participants[0]?.customer?.displayName) || contains(appointment.vehicles[0]?.vehicle.vin) || contains(appointment.vehicles[0]?.vehicle.licensePlate)).slice(0, 4),
      customers: customerRecords.filter((customer) => contains(customer.displayName) || contains(customer.customerNumber) || contains(customer.phoneNumber) || contains(customer.email)).slice(0, 4),
      inventoryUnits: inventoryUnitRecords.filter((unit) => contains(unit.inventoryNumber) || contains(vehicleLabel(unit.vehicle)) || contains(unit.vehicle.vin) || contains(unit.vehicle.stockNumber)).slice(0, 4),
      repairOrders: repairOrderRecords.filter((order) => contains(order.repairOrderNumber) || contains(order.customer?.displayName) || contains(vehicleLabel(order.vehicle)) || contains(order.vehicle.vin) || contains(order.vehicle.licensePlate)).slice(0, 4),
      vehicles: vehicleRecords.filter((vehicle) => contains(vehicleLabel(vehicle)) || contains(vehicle.vin) || contains(vehicle.licensePlate)).slice(0, 4),
    };
  }, [arrivalMode, arrivalQuery, customerRecords, inventoryUnitRecords, options.appointments, repairOrderRecords, vehicleRecords]);
  const selectedVehicle = vehicleRecords.find((vehicle) => vehicle.id === form.vehicleId);
  const isCustomerVehicle = form.vehicleRelationship === "CUSTOMER_VEHICLE";
  const customerCheckIn = isCustomerVehicle && !sourceHandoff && !isAutobodyReturn(returnTo);
  const safetyVehicleDetailsReady = Boolean(selectedVehicle?.year && selectedVehicle?.make && selectedVehicle?.model);
  const safetyVehicleYear = selectedVehicle?.year ?? null;
  const safetyVehicleMake = selectedVehicle?.make ?? null;
  const safetyVehicleModel = selectedVehicle?.model ?? null;
  const safetyIntelligence = rawSafetyIntelligence && rawSafetyIntelligence.model.year === safetyVehicleYear && rawSafetyIntelligence.model.make.toUpperCase() === safetyVehicleMake?.trim().toUpperCase() && rawSafetyIntelligence.model.model.toUpperCase() === safetyVehicleModel?.trim().toUpperCase() && rawSafetyIntelligence.concernEvaluated === form.concernSummary.trim().slice(0, 2000) ? rawSafetyIntelligence : null;
  const selectedVehicleOrders = repairOrderRecords.filter((order) => order.vehicle.id === form.vehicleId).slice().sort((left, right) => new Date(left.openedAt).getTime() - new Date(right.openedAt).getTime());
  const openVehicleOrders = selectedVehicleOrders.filter((order) => !order.closedAt);
  const eligibleOpenOrders = customerCheckIn && form.customerId ? openVehicleOrders.filter(order => order.customer?.id === form.customerId && order.origin === "CUSTOMER_REPAIR" && order.locationId === form.locationId) : openVehicleOrders;
  const conflictingOpenOrder = customerCheckIn && Boolean(form.customerId) && openVehicleOrders.length > 0 && eligibleOpenOrders.length === 0;
  const sameConcernOrder = form.concernSummary.trim().length > 0 ? eligibleOpenOrders.find((order) => isSameRepairOrderConcern(order.serviceVisit.concernSummary, form.concernSummary)) : undefined;
  const requiresRepairOrderDecision = form.concernSummary.trim().length > 0 && openVehicleOrders.length > 0 && !sameConcernOrder;
  const singleOpenVehicleOrder = eligibleOpenOrders.length === 1 ? eligibleOpenOrders[0] : null;
  const existingRepairOrderToOpen = sameConcernOrder ?? (!newRepairOrderConfirmed || customerCheckIn ? singleOpenVehicleOrder : null);
  const existingOrderAction = customerCheckIn ? "Review / add concern to existing RO" : "Open Labor Guide for this RO";
  const selectedCustomer = customerRecords.find((customer) => customer.id === form.customerId);
  const selectedInventoryUnit = inventoryUnitRecords.find((unit) => unit.id === form.inventoryUnitId && unit.vehicle.id === form.vehicleId);
  const customerDraftReady = isServiceIntakeCustomerDraftReady(newCustomer);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- vehicle color is a local editable draft reset when the selected vehicle changes.
    setVehicleColorDraft(selectedVehicle?.color ?? "");
  }, [selectedVehicle?.color, selectedVehicle?.id]);
  const assignableTechnicians = technicianOptions(options.users);
  const repairCapableTechnicians = assignableTechnicians.filter(isRepairCapable);
  const otherActiveStaff = assignableTechnicians.filter((user) => !isRepairCapable(user));
  const isDealershipInventory = form.vehicleRelationship === "DEALERSHIP_INVENTORY";
  const canCompleteRelationshipIntake = isCustomerVehicle || isDealershipInventory;
  const inventoryUnitRequired = isDealershipInventory && !selectedInventoryUnit;
  const inventoryReturnQuery = new URLSearchParams({ intakeSource: "INVENTORY_RECON", vehicleId: selectedVehicle?.id ?? "" });
  if (returnTo) inventoryReturnQuery.set("returnTo", returnTo);
  if (reviewWorkbench) inventoryReturnQuery.set("reviewWorkbench", "1");
  const inventoryEstablishmentHref = selectedVehicle ? `/vehicles/${encodeURIComponent(selectedVehicle.id)}/intake?${new URLSearchParams({ returnTo: `/vehicles/repair-orders?${inventoryReturnQuery}` })}` : "/vehicles/inventory/units";
  const acquisitionHref = selectedVehicle ? `/vehicles/acquisition-appraisal?vehicleId=${encodeURIComponent(selectedVehicle.id)}&returnTo=${encodeURIComponent(`/vehicles/repair-orders?intakeSource=INVENTORY_RECON&vehicleId=${encodeURIComponent(selectedVehicle.id)}${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ""}`)}` : "/vehicles/acquisition-appraisal";
  const decodedVehicleReadyToCreate = Boolean(vehicleIdentityPreview?.identity?.vin && vehicleIdentityConfirmed && vehicleOdometer && vehicleQuickDetails.year && vehicleQuickDetails.make.trim() && vehicleQuickDetails.model.trim());
  const checkInLocationId = (isDealershipInventory ? selectedInventoryUnit?.locationId : null) ?? form.locationId;
  const selectedLocation = options.locations.find((location) => location.id === checkInLocationId);
  const selectedOwner = assignableTechnicians.find((user) => user.id === form.ownerUserId);
  const selectedVendor = repairVendorRecords.find((vendor) => vendor.id === form.vendorId);
  const usesOutsideVendor = form.executionPath === "OUTSIDE_VENDOR";
  const plannedOutsideVendor = isDealershipInventory && usesOutsideVendor;
  const effectiveVendorScope = form.vendorScope.trim() || form.concernSummary.trim();
  const plannedOrphan = plannedOutsideVendor && sameConcernOrder && sameConcernOrder.inventoryUnitId === selectedInventoryUnit?.id && sameConcernOrder.serviceVisit.arrivedAt === null && record(sameConcernOrder.serviceVisit.sourceSnapshot).plannedOutsideVendor === true && !sameConcernOrder.vendorWorks?.length ? sameConcernOrder.id : null;
  const retryVendorOrderId = pendingVendorOrderId || plannedOrphan;
  const checklist = [
    { label: isDealershipInventory ? "Canonical inventory unit selected" : "Customer selected", ready: isDealershipInventory ? Boolean(selectedInventoryUnit) : isCustomerVehicle && Boolean(form.customerId) },
    { label: "Vehicle selected", ready: Boolean(form.vehicleId) },
    { label: "Concern captured", ready: form.concernSummary.trim().length > 0 },
    { label: "Repair-order decision", ready: !requiresRepairOrderDecision || newRepairOrderConfirmed || Boolean(existingRepairOrderToOpen) },
    { label: "Keys & transportation", ready: form.keysReceivedCount >= 0 && Boolean(form.transportMode) },
    { label: isDealershipInventory ? "Internal repair readiness" : "Live service readiness", ready: isDealershipInventory ? Boolean(selectedInventoryUnit) : Boolean(readiness) },
    { label: usesOutsideVendor ? "Vendor route & target" : "Intake owner & target", ready: Boolean(form.ownerUserId && form.targetAt && (!usesOutsideVendor || form.vendorId && effectiveVendorScope.length > 0 && form.vendorExpectedReturnAt)) },
    { label: "Consent disposition", ready: form.consentStatus !== "DOCUMENTED" || Boolean(form.consentReference && form.consentedAt) },
  ];
  const ready = checklist.every((item) => item.ready);
  const nextActionLabel = plannedOutsideVendor && retryVendorOrderId ? "Retry saving vendor plan" : earlyReconPath ? usesOutsideVendor
    ? plannedOutsideVendor ? pendingVendorOrderId ? "Retry saving vendor plan" : "Create planned outside repair order" : pendingVendorOrderId ? "Record vendor handoff on existing order" : "Open repair order & record vendor handoff"
    : "Open shop repair order"
    : sourceHandoff && openVehicleOrders.length && form.customerId
    ? "Review Existing Repair Orders"
    : !canCompleteRelationshipIntake
    ? form.vehicleRelationship === "TRADE_ACQUISITION" ? "Continue to Acquisition Review" : "Document Ownership / Custody"
    : isCustomerVehicle && !form.customerId && !sameConcernOrder
    ? "Add / Select Customer"
    : !form.vehicleId
      ? arrivalQueryIsVin
        ? !vehicleIdentityPreview
          ? vehicleIdentityBusy ? "Decoding VIN" : "Decode VIN"
          : decodedVehicleReadyToCreate ? "Add & Select Vehicle" : "Confirm Vehicle & Odometer"
        : "Add / Select Vehicle"
      : inventoryUnitRequired && !existingRepairOrderToOpen
        ? "Establish Inventory Unit"
      : form.concernSummary.trim().length === 0
        ? isDealershipInventory ? "Capture Inventory Concern" : "Capture Customer Concern"
        : sameConcernOrder
          ? usesOutsideVendor ? "Route to vendor & open RO" : customerCheckIn ? existingOrderAction : "Use Existing Repair Order"
        : existingRepairOrderToOpen
          ? usesOutsideVendor ? "Route to vendor & open RO" : customerCheckIn ? existingOrderAction : "Open Existing RO in Labor Guide"
          : requiresRepairOrderDecision && !newRepairOrderConfirmed
            ? customerCheckIn ? "Review existing repair order" : "Choose Existing or Create New RO"
        : isCustomerVehicle && !readiness
          ? "Refresh Live Readiness"
          : !form.ownerUserId || !form.targetAt || usesOutsideVendor && (!form.vendorId || effectiveVendorScope.length === 0 || !form.vendorExpectedReturnAt)
            ? usesOutsideVendor ? "Select Vendor & Return Target" : "Assign Technician & Target"
            : form.consentStatus === "DOCUMENTED" && (!form.consentReference || !form.consentedAt)
              ? "Complete Authorization"
              : plannedOutsideVendor ? "Create planned outside repair order" : "Complete Check-In & Create Repair Order";
  const manualDecodeNotice = Boolean(vehicleIdentityPreview?.decodeUnavailable && notice === "VIN and duplicate checks passed. Automatic decoding is unavailable; enter the vehicle details below.");
  const noticeIsError = !manualDecodeNotice && /could not|invalid|required|cannot|failed|unavailable|complete the required/i.test(notice);
  const arrivalMatchCount = arrivalMatches.appointments.length + arrivalMatches.customers.length + arrivalMatches.inventoryUnits.length + arrivalMatches.repairOrders.length + arrivalMatches.vehicles.length;
  const identityIntelligenceRows = [
    {
      key: "search",
      label: "Search / decode",
      ready: Boolean(selectedVehicle) || arrivalQueryIsVin || arrivalMatchCount > 0,
      value: selectedVehicle ? "Canonical vehicle selected" : vehicleIdentityPreview?.identity?.vin ? "VIN validated; duplicate check complete" : arrivalQueryIsVin ? "VIN ready for decode if no local match exists" : arrivalMatchCount ? `${arrivalMatchCount} possible local match${arrivalMatchCount === 1 ? "" : "es"}` : "Search by VIN, stock, plate, customer, appointment, or RO",
    },
    {
      key: "canonical",
      label: "Canonical record",
      ready: Boolean(selectedVehicle),
      value: selectedVehicle ? vehicleLabel(selectedVehicle) : "No vehicle selected yet",
    },
    {
      key: "decode",
      label: "Decoded identity",
      ready: Boolean(selectedVehicleDetails || vehicleIdentityPreview?.decode),
      value: selectedVehicleDetails ? `${selectedVehicleDetails.provider} specification snapshot available` : vehicleIdentityPreview?.decode ? `Decoded ${[vehicleQuickDetails.year, vehicleQuickDetails.make, vehicleQuickDetails.model].filter(Boolean).join(" ")}` : vehicleIdentityPreview?.decodeUnavailable ? "Not decoded - enter vehicle details manually" : selectedVehicleDetailsLoading || vehicleIdentityBusy ? "Retrieving decoded vehicle information" : "Decode appears after selection or complete VIN entry",
    },
    {
      key: "source",
      label: isDealershipInventory ? "Inventory source" : "Customer source",
      ready: isDealershipInventory ? Boolean(selectedInventoryUnit) : Boolean(selectedCustomer || readiness?.appointment),
      value: isDealershipInventory ? selectedInventoryUnit ? `${selectedInventoryUnit.inventoryNumber} linked` : "Inventory unit required for internal recon" : selectedCustomer ? selectedCustomer.displayName : readiness?.appointment ? readiness.appointment.appointmentNumber : "Customer or appointment not selected",
    },
  ];

  const evaluateReadiness = useCallback(async () => {
    if (form.vehicleRelationship === "DEALERSHIP_INVENTORY") {
      setReadiness(null);
      setReadinessError("");
      return null;
    }
    if (!form.customerId || !form.vehicleId || !form.locationId || !form.arrivedAt) {
      setReadiness(null);
      setReadinessError("");
      return null;
    }
    setReadinessLoading(true);
    setReadinessError("");
    try {
      const response = await fetch("/api/service-intake/readiness", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        ...(handoffAppointmentId === "walk-in" ? { walkIn: true } : handoffAppointmentId ? { appointmentId: handoffAppointmentId } : {}),
        ...(sourceHandoff ? { includeAppointmentChoices: true, sourceTaskId: sourceHandoff.taskId } : {}),
        arrivedAt: new Date(form.arrivedAt).toISOString(), customerId: form.customerId, locationId: form.locationId, vehicleId: form.vehicleId
      }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.readiness) throw new Error(body.error ?? "Live service readiness is unavailable.");
      setReadiness(body.readiness as ServiceReadiness);
      return body.readiness as ServiceReadiness;
    } catch (error) {
      setReadiness(null);
      setReadinessError(error instanceof Error ? error.message : "Live service readiness is unavailable.");
      return null;
    } finally {
      setReadinessLoading(false);
    }
  }, [form.arrivedAt, form.customerId, form.locationId, form.vehicleId, form.vehicleRelationship, handoffAppointmentId, sourceHandoff]);

  useEffect(() => {
    const timer = window.setTimeout(() => void evaluateReadiness(), 0);
    return () => window.clearTimeout(timer);
  }, [evaluateReadiness]);

  useEffect(() => {
    if (!sourceHandoff || !form.vehicleId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ vehicleId: form.vehicleId });
    void fetch(`/api/tasks/${encodeURIComponent(sourceHandoff.taskId)}/service-handoff?${params}`, { signal: controller.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        if (!controller.signal.aborted) {
          setRepairOrderRecords(records => mergeById(records.filter(order => order.vehicle.id !== form.vehicleId || order.closedAt), body.orders));
        }
      }).catch(error => {
        if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : "Open orders could not be loaded.");
      });
    return () => controller.abort();
  }, [form.vehicleId, sourceHandoff]);

  useEffect(() => {
    if (!serviceIntakeDraftKey) return;
    const timer = window.setTimeout(() => {
      try {
        const saved = window.localStorage.getItem(serviceIntakeDraftKey);
        if (!saved) return;
        const draft = JSON.parse(saved) as Partial<{
          customerRecords: ServiceIntakeOptions["customers"];
          form: IntakeState;
          handoffAppointmentId: string;
          pendingVendorOrderId: string;
          incomingConcern: string;
          vehicleRecords: ServiceIntakeOptions["vehicles"];
        }>;
        const draftForm = draft.form;
        if (!intakeDraftMatchesConcern(initialConcernSummary, draft)) {
          setDraftFeedback({ error: false, message: "Previous draft not restored because this intake has a new concern." });
          return;
        }
        if (!draftForm || (sourceHandoff && ((initialCustomerId && draftForm.customerId !== initialCustomerId) ||
            (initialVehicleId && draftForm.vehicleId !== initialVehicleId)))) return;
        if (initialLocationId && (draftForm.locationId !== initialLocationId || draftForm.customerId !== initialCustomerId || draftForm.vehicleId !== initialVehicleId)) return;
        if (earlyReconPath && (draftForm?.vehicleId !== initialVehicleId || draftForm.vehicleRelationship !== "DEALERSHIP_INVENTORY")) return;
        if (draft.customerRecords) setCustomerRecords((records) => mergeById(records, draft.customerRecords));
        if (draft.vehicleRecords) setVehicleRecords((records) => mergeById(records, draft.vehicleRecords));
        if (draftForm) {
          setForm((current) => {
            const vehicleId = draftForm.vehicleId;
            const vehicleRelationship = earlyReconPath ? "DEALERSHIP_INVENTORY" : draftForm.vehicleRelationship || current.vehicleRelationship;
            const inventoryUnitId = vehicleRelationship === "DEALERSHIP_INVENTORY"
              ? options.inventoryUnits.find((unit) => unit.vehicle.id === vehicleId)?.id ?? ""
              : "";
            return {
              ...current,
              ...draftForm,
              customerId: draftForm.customerId,
              concernSummary: draftForm.concernSummary ?? current.concernSummary,
              inventoryUnitId,
              locationId: options.locations.some((location) => location.id === draftForm.locationId) ? draftForm.locationId : current.locationId,
              ownerUserId: technicianOptions(options.users).some((user) => user.id === draftForm.ownerUserId) ? draftForm.ownerUserId : current.ownerUserId,
              vendorScope: draftForm.vendorScope ?? current.vendorScope,
              vehicleId,
              vehicleRelationship,
            };
          });
        }
        if (typeof draft.pendingVendorOrderId === "string" && options.repairOrders.some(order => order.id === draft.pendingVendorOrderId && order.vehicle.id === draftForm.vehicleId)) setPendingVendorOrderId(draft.pendingVendorOrderId);
        if (sourceHandoff && typeof draft.handoffAppointmentId === "string") setHandoffAppointmentId(draft.handoffAppointmentId);
        setDraftFeedback({ error: false, message: "Draft restored from this browser." });
      } catch {
        // Storage can be blocked. Keep the intake editable.
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [earlyReconPath, initialConcernSummary, initialCustomerId, initialLocationId, initialVehicleId, options.inventoryUnits, options.locations, options.repairOrders, options.users, serviceIntakeDraftKey, sourceHandoff]);

  useEffect(() => {
    if (form.vehicleRelationship !== "DEALERSHIP_INVENTORY" || !form.vehicleId || form.inventoryUnitId) return;
    const existingUnit = inventoryUnitRecords.find((unit) => unit.vehicle.id === form.vehicleId);
    if (!existingUnit) return;
    const timer = window.setTimeout(() => setForm((current) => ({ ...current, inventoryUnitId: existingUnit.id, locationId: existingUnit.locationId })), 0);
    return () => window.clearTimeout(timer);
  }, [form.inventoryUnitId, form.vehicleId, form.vehicleRelationship, inventoryUnitRecords]);

  const transferredDraftKey = useRef<string | null>(null);
  const persistDraft = useCallback((key = serviceIntakeDraftKey, savedVendorOrderId = pendingVendorOrderId) => {
    if (key && transferredDraftKey.current === key) return true;
    if (!key) return false;
    try {
      window.localStorage.setItem(key, JSON.stringify({
        form, handoffAppointmentId, pendingVendorOrderId: savedVendorOrderId, incomingConcern: initialConcernSummary.trim().slice(0, 2000),
        customerRecords: customerRecords.filter(customer => customer.id === form.customerId),
        vehicleRecords: vehicleRecords.filter(vehicle => vehicle.id === form.vehicleId),
      }));
      return true;
    } catch { return false; }
  }, [customerRecords, form, handoffAppointmentId, initialConcernSummary, pendingVendorOrderId, serviceIntakeDraftKey, vehicleRecords]);

  function clearDraft() {
    if (!serviceIntakeDraftKey) return;
    try { window.localStorage.removeItem(serviceIntakeDraftKey); } catch { /* Work is already saved. */ }
    setDraftFeedback(null);
  }

  useEffect(() => {
    if (sourceHandoff || !serviceIntakeDraftKey || created || busy) return;
    const timer = window.setTimeout(() => { persistDraft(); }, 250);
    return () => window.clearTimeout(timer);
  }, [busy, created, persistDraft, serviceIntakeDraftKey, sourceHandoff]);

  function saveDraft() {
    const saved = persistDraft();
    setDraftFeedback({ error: !saved, message: saved
      ? "Draft saved in this browser. Vehicle check-in is not complete."
      : "Draft could not be saved in this browser. Keep this tab open to retain your entries." });
  }

  function saveInventoryReturnDraft() {
    const key = serviceIntakeDraftStorageKey(currentUserId, "", form.vehicleId, "DEALERSHIP_INVENTORY", returnTo, undefined, undefined);
    if (!persistDraft(key)) return false;
    // The vehicle-specific copy is durable. Do not let a pending autosave revive the generic intake.
    if (serviceIntakeDraftKey && key !== serviceIntakeDraftKey) {
      transferredDraftKey.current = serviceIntakeDraftKey;
      try { window.localStorage.removeItem(serviceIntakeDraftKey); } catch { /* The vehicle-specific copy is already saved. */ }
    }
    return true;
  }

  function update<K extends keyof IntakeState>(key: K, value: IntakeState[K]) {
    if (key === "concernSummary" || key === "vehicleId") setNewRepairOrderConfirmed(false);
    setForm((current) => ({ ...current, [key]: value }));
  }

  function addPrompt(prompt: string) {
    setForm((current) => ({ ...current, concernSummary: current.concernSummary ? `${current.concernSummary.trim()} ${prompt}` : prompt }));
  }

  function flagSafetyReview() {
    const concernMatches = safetyIntelligence?.recalls.filter((recall) => recall.relevance === "CONCERN_MATCH").length ?? 0;
    const parkGuidance = safetyIntelligence?.recalls.filter((recall) => recall.parkIt || recall.parkOutside).length ?? 0;
    const advisory = safetyIntelligence?.sources?.recalls.status !== "AVAILABLE" || safetyIntelligence.coverage?.recallCampaigns == null ? "[NHTSA advisory] Recall information not current or incomplete; verify VIN status before repair decisions." : `[NHTSA advisory] ${concernMatches} possible concern match${concernMatches === 1 ? "" : "es"}; ${parkGuidance} model campaign${parkGuidance === 1 ? "" : "s"} with park guidance. VIN-specific recall status must be verified before repair decisions.`;
    setForm((current) => ({ ...current, intakeNotes: current.intakeNotes.includes("[NHTSA advisory]") ? current.intakeNotes : [current.intakeNotes.trim(), advisory].filter(Boolean).join("\n"), urgency: "SAFETY_CONCERN" }));
    setNotice("Safety review flagged for technician handoff. The advisory does not confirm an open recall; verify the VIN with NHTSA or the manufacturer.");
  }

  function chooseCustomer(customerId: string) {
    resetVehicleIdentityPreview();
    update("customerId", customerId);
    setArrivalQuery("");
    setNotice(form.vehicleId ? "Customer selected. Capture the concern, then refresh live readiness." : "Customer selected. Add or select the vehicle next.");
  }

  function chooseVehicle(vehicleId: string) {
    resetVehicleIdentityPreview();
    const inventoryUnitId = form.vehicleRelationship === "DEALERSHIP_INVENTORY" ? inventoryUnitRecords.find((unit) => unit.vehicle.id === vehicleId)?.id ?? "" : "";
    const vehicle = vehicleRecords.find((record) => record.id === vehicleId);
    setNewRepairOrderConfirmed(false);
    setVehicleColorDraft(vehicle?.color ?? "");
    setForm((current) => ({ ...current, inventoryUnitId, vehicleId }));
    setArrivalQuery("");
    setNotice(form.vehicleRelationship === "DEALERSHIP_INVENTORY" ? inventoryUnitId ? "Dealership vehicle and its active inventory unit were selected." : "Dealership vehicle selected. Continue to Inventory Establishment for this vehicle to establish its inventory unit before internal recon." : form.customerId ? "Vehicle selected. Capture the concern, then refresh live readiness." : "Vehicle selected. Add or select the customer next.");
  }

  async function saveSelectedVehicleColor() {
    if (!selectedVehicle) return;
    const color = vehicleColorDraft.trim();
    if (!color) {
      setNotice("Enter the vehicle color before saving.");
      return;
    }
    if (color.toLocaleLowerCase() === String(selectedVehicle.color ?? "").trim().toLocaleLowerCase()) {
      setNotice("Vehicle color is already current.");
      return;
    }
    setVehicleColorBusy(true);
    setNotice("");
    try {
      const response = await fetch(`/api/vehicles/${encodeURIComponent(selectedVehicle.id)}/commands`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "CORRECT_COLOR",
          color,
          expectedVersion: selectedVehicle.version ?? 0,
          idempotencyKey: crypto.randomUUID(),
          locationId: checkInLocationId,
          reason: selectedVehicle.color ? "Correct vehicle color during intake." : "Record missing vehicle color during intake.",
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "Vehicle color could not be saved.");
      const version = Number(body.version ?? body.result?.version ?? (selectedVehicle.version ?? 0) + 1);
      setVehicleRecords((records) => records.map((vehicle) => vehicle.id === selectedVehicle.id ? { ...vehicle, color, version } : vehicle));
      setInventoryUnitRecords((records) => records.map((unit) => unit.vehicle.id === selectedVehicle.id ? { ...unit, vehicle: { ...unit.vehicle, color, version } } : unit));
      setNotice(`Vehicle color saved as ${color}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Vehicle color could not be saved.");
    } finally {
      setVehicleColorBusy(false);
    }
  }

  function chooseVehicleRelationship(vehicleRelationship: VehicleRelationshipIntent) {
    const inventoryUnitId = vehicleRelationship === "DEALERSHIP_INVENTORY" && form.vehicleId ? inventoryUnitRecords.find((unit) => unit.vehicle.id === form.vehicleId)?.id ?? "" : "";
    setForm((current) => ({
      ...current,
      consentStatus: vehicleRelationship === "DEALERSHIP_INVENTORY" ? "NOT_REQUIRED" : current.consentStatus === "NOT_REQUIRED" ? "PENDING" : current.consentStatus,
      customerId: vehicleRelationship === "CUSTOMER_VEHICLE" ? current.customerId : "",
      inventoryUnitId,
      nextAction: vehicleRelationship === "DEALERSHIP_INVENTORY" ? "Review repair concern and begin inspection" : "Complete intake review and prepare for digital vehicle inspection",
      transportMode: vehicleRelationship === "DEALERSHIP_INVENTORY" ? "INTERNAL_TRANSPORT" : current.transportMode === "INTERNAL_TRANSPORT" ? "DROP_OFF" : current.transportMode,
      vehicleRelationship,
    }));
    setDrawer(null);
    setNotice(vehicleRelationship === "DEALERSHIP_INVENTORY" ? inventoryUnitId ? "Dealership inventory selected. No customer is required; the existing inventory unit is linked." : "Dealership inventory selected. No customer is required; select an existing inventory vehicle or continue to Inventory Establishment to establish inventory." : vehicleRelationship === "CUSTOMER_VEHICLE" ? "Customer vehicle selected. Add or select the canonical customer and vehicle." : vehicleRelationship === "TRADE_ACQUISITION" ? "Trade/acquisition candidates continue through governed appraisal before an inventory unit is created." : "Ownership is unconfirmed. Document custody and establish the relationship before creating customer or inventory work.");
  }

  function chooseAppointment(appointment: ServiceIntakeOptions["appointments"][number]) {
    resetVehicleIdentityPreview();
    const customer = appointment.participants[0]?.customer;
    const vehicle = appointment.vehicles[0]?.vehicle;
    if (customer && !customerRecords.some((record) => record.id === customer.id)) setCustomerRecords((records) => [...records, customer]);
    if (vehicle && !vehicleRecords.some((record) => record.id === vehicle.id)) setVehicleRecords((records) => [...records, vehicle]);
    setNewRepairOrderConfirmed(false);
    if (sourceHandoff || initialAppointmentId) setHandoffAppointmentId(appointment.id);
    setForm((current) => ({ ...current, customerId: customer?.id ?? current.customerId, vehicleId: vehicle?.id ?? current.vehicleId, locationId: appointment.locationId || current.locationId }));
    setArrivalQuery("");
    setNotice("Appointment context selected. Confirm the concern and live readiness before creating the repair order.");
  }

  const loadSelectedVehicleDetails = useCallback(async (vehicleId: string) => {
    const sequence = ++detailRequest.current;
    setSelectedVehicleDetails(null);
    setSelectedVehicleDetailsLoading(false);
    const vehicle = vehicleRecords.find((record) => record.id === vehicleId) ?? options.vehicles.find((record) => record.id === vehicleId);
    setSelectedVehicleDetailsError("");
    if (!vehicle) {
      setSelectedVehicleDetails(null);
      return;
    }
    const stored = detailsFromSnapshot(vehicle.specificationSnapshot);
    if (stored) {
      setSelectedVehicleDetails(stored);
      return;
    }
    if (!vehicle.vin) {
      setSelectedVehicleDetails(null);
      setSelectedVehicleDetailsError("This canonical vehicle does not have a VIN or a decoded specification snapshot.");
      return;
    }
    setSelectedVehicleDetailsLoading(true);
    try {
      const response = await fetch("/api/inventory-console/workflows/add-vehicle/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lookupType: "VIN", vin: vehicle.vin }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.decode?.decoded) throw new Error(body.error ?? "Decoded vehicle information is unavailable.");
      if (sequence === detailRequest.current) setSelectedVehicleDetails({ decoded: body.decode.decoded as VehicleDecode, provider: String(body.decode.provider ?? "NHTSA_VPIC"), retrievedAt: typeof body.decode.retrievedAt === "string" ? body.decode.retrievedAt : null, source: "LIVE_DECODE", warnings: Array.isArray(body.decode.warnings) ? body.decode.warnings.filter((item: unknown): item is string => typeof item === "string") : [] });
    } catch (error) {
      if (sequence === detailRequest.current) { setSelectedVehicleDetails(null);
      setSelectedVehicleDetailsError(error instanceof Error ? error.message : "Decoded vehicle information is unavailable."); }
    } finally {
      if (sequence === detailRequest.current) setSelectedVehicleDetailsLoading(false);
    }
  }, [options.vehicles, vehicleRecords]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (form.vehicleId) void loadSelectedVehicleDetails(form.vehicleId);
      else {
        setSelectedVehicleDetails(null);
        setSelectedVehicleDetailsError("");
      }
    }, 0);
    // Invalidate all outstanding requests for this vehicle, including manual refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { window.clearTimeout(timer); detailRequest.current++; };
  }, [form.vehicleId, loadSelectedVehicleDetails]);

  async function loadSafetyIntelligence(refresh = false) {
    const sequence = ++safetyRequest.current;
    if (!form.vehicleId || !safetyVehicleDetailsReady) {
      setSafetyIntelligenceLoading(false);
      setSafetyIntelligence(null);
      setSafetyIntelligenceError("");
      return;
    }
    const year = safetyVehicleYear;
    const make = safetyVehicleMake;
    const model = safetyVehicleModel;
    if (!year || !make || !model) {
      setSafetyIntelligenceLoading(false);
      setSafetyIntelligence(null);
      setSafetyIntelligenceError("Year, make, and model are required before safety intelligence can be checked.");
      return;
    }
    setSafetyIntelligenceLoading(true);
    setSafetyIntelligenceError("");
    try {
      const response = await fetch("/api/service-intake/safety-intelligence", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ concern: form.concernSummary, make, model, year, vehicleId: form.vehicleId, refresh }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.safetyIntelligence) throw new Error(body.error ?? "Vehicle safety intelligence is unavailable.");
      if (sequence === safetyRequest.current) setSafetyIntelligence(body.safetyIntelligence as NhtsaSafetyIntelligence);
    } catch (error) {
      if (sequence === safetyRequest.current) { setSafetyIntelligence(null); setSafetyIntelligenceError(error instanceof Error ? error.message : "Vehicle safety intelligence is unavailable."); }
    } finally {
      if (sequence === safetyRequest.current) setSafetyIntelligenceLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void loadSafetyIntelligence(), form.concernSummary.trim() ? 650 : 0);
    // This is a request epoch, not a DOM ref; invalidate the latest request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { window.clearTimeout(timer); safetyRequest.current++; };
    // The safety refresh reads the primitive vehicle facts above; keep the effect tied to those values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.concernSummary, form.vehicleId, safetyVehicleDetailsReady, safetyVehicleMake, safetyVehicleModel, safetyVehicleYear]);

  async function runArrivalSearch() {
    if (vehicleIdentityBusy || vehicleIdentityRequest.current) return;
    setArrivalMode("search");
    const query = arrivalQuery.trim();
    if (query.length < 2) {
      arrivalSearchRef.current?.focus();
      setNotice("Enter at least two characters, or scan or enter the complete VIN, before searching local records.");
      return;
    }
    if (localVinMatch) {
      chooseVehicle(localVinMatch.id);
      setVehicleAddOpen(false);
      resetVehicleIdentityPreview();
      setNotice("Exact VIN match found. The canonical vehicle and any active inventory unit were selected.");
      return;
    }
    const queryMatchesCurrentVehicle = selectedVehicle && [selectedVehicle.vin, selectedVehicle.stockNumber, selectedVehicle.licensePlate, selectedVehicle.vehicleNumber, vehicleLabel(selectedVehicle)].some((value) => String(value ?? "").toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    if (selectedVehicle && !queryMatchesCurrentVehicle) {
      setNewRepairOrderConfirmed(false);
      setSelectedVehicleDetails(null);
      setSafetyIntelligence(null);
      setReadiness(null);
      setForm((current) => ({ ...current, inventoryUnitId: "", vehicleId: "" }));
    }
    if (arrivalQueryIsVin && !localVinMatch) {
      setNewRepairOrderConfirmed(false);
      setSelectedVehicleDetails(null);
      setSafetyIntelligence(null);
      setReadiness(null);
      setForm((current) => current.vehicleId ? { ...current, inventoryUnitId: "", vehicleId: "" } : current);
      setVehicleAddOpen(true);
      resetVehicleIdentityPreview();
      setNotice("No local vehicle matches this VIN. Decoding it now so staff can add the canonical vehicle without leaving intake.");
      await decodeVehicleForIntake();
      return;
    }
    setVehicleAddOpen(false);
    resetVehicleIdentityPreview();
    const matchCount = arrivalMatches.appointments.length + arrivalMatches.customers.length + arrivalMatches.inventoryUnits.length + arrivalMatches.repairOrders.length + arrivalMatches.vehicles.length;
    const incompleteVinSearch = /^[A-HJ-NPR-Z0-9]+$/.test(normalizedArrivalVin) && normalizedArrivalVin.length >= 8 && normalizedArrivalVin.length < 17;
    if (!matchCount && incompleteVinSearch) {
      setVehicleAddOpen(true);
      setNotice(`VIN appears incomplete: ${normalizedArrivalVin.length}/17 characters entered. Enter the complete 17-character VIN to decode and add the dealership vehicle.`);
      arrivalSearchRef.current?.focus();
      return;
    }
    setNotice(matchCount ? `${matchCount} local match${matchCount === 1 ? "" : "es"} found. Select the correct ${isDealershipInventory ? "inventory unit or vehicle" : "customer, vehicle, appointment, or repair order"} below.` : isDealershipInventory ? "No matching local inventory record was found. Enter the complete VIN to decode and add the dealership vehicle." : "No matching local record was found. Add a customer, or enter the complete VIN to decode and add a vehicle.");
  }

  function runNextRequiredAction() {
    if (!canCompleteRelationshipIntake) {
      setNotice(form.vehicleRelationship === "TRADE_ACQUISITION" ? "Continue to Acquisition Review to establish an eligible inventory relationship." : "Document custody and establish ownership before creating customer or inventory work.");
      return;
    }
    if (isCustomerVehicle && !form.customerId) {
      setCustomerDrawerMessage("");
      setDrawer("customer");
      setNotice("Add or select the canonical customer before the repair order can be created.");
      return;
    }
    if (!form.vehicleId) {
      setVehicleAddOpen(true);
      if (arrivalQueryIsVin) {
        if (!vehicleIdentityPreview) {
          if (!vehicleIdentityBusy) void decodeVehicleForIntake();
          setNotice(vehicleIdentityBusy ? "Decoding this VIN now. The vehicle details will appear here when the check finishes." : "Decoding this VIN now so it can be added and selected without leaving intake.");
          return;
        }
        if (decodedVehicleReadyToCreate) {
          void createAndSelectDecodedVehicle();
          return;
        }
        vehicleAddSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        setNotice(vehicleIdentityPreview.decodeUnavailable ? "Enter the year, make, model, and current odometer, then confirm the vehicle to add it." : "Confirm the decoded vehicle and enter the current odometer, then add and select it.");
        return;
      }
      arrivalSearchRef.current?.focus();
      setNotice("Search the local database by VIN first. If no vehicle is found, enter the 17-character VIN to decode and add it here.");
      return;
    }
    if (inventoryUnitRequired) {
      setNotice("An existing inventory unit for this vehicle is required. Continue to Inventory Establishment to open its canonical inventory cycle and confirm acquisition, then return to intake.");
      window.requestAnimationFrame(() => {
        inventoryUnitSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        window.requestAnimationFrame(() => {
          inventoryUnitSectionRef.current?.querySelector<HTMLAnchorElement>("a")?.focus();
        });
      });
      return;
    }
    if (form.concernSummary.trim().length === 0) {
      concernRef.current?.focus();
      setNotice("Capture the customer concern before creating the repair order.");
      return;
    }
    if (requiresRepairOrderDecision && !newRepairOrderConfirmed) {
      repairOrderDecisionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      setNotice(customerCheckIn ? "Choose the open repair order that covers this vehicle's current work." : "This VIN already has open repair work. Choose an existing RO or confirm a separate RO for the different concern.");
      return;
    }
    if (isCustomerVehicle && !readiness) {
      void evaluateReadiness();
      setNotice("Refreshing live readiness. The repair order can be created after appointment and capacity facts are available.");
      return;
    }
    setNotice(usesOutsideVendor ? "Select the outside vendor, requested work, accountable advisor, and expected return before continuing." : "Complete the remaining owner, target, or authorization fields before creating the repair order.");
  }

  function runFooterAction() {
    setCheckInError("");
    if (earlyReconPath || plannedOutsideVendor && retryVendorOrderId) {
      formRef.current?.requestSubmit();
      return;
    }
    if (sourceHandoff && openVehicleOrders.length && form.customerId) {
      repairOrderDecisionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      setNotice("Review the open orders and link only the order that covers this visit.");
      return;
    }
    if (conflictingOpenOrder) {
      setNotice("This vehicle has an active RO under a different customer or location. Review the existing record before starting or adding work.");
      repairOrderDecisionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const canOpenExisting = !customerCheckIn || Boolean(form.customerId);
    if (existingRepairOrderToOpen && canOpenExisting && (!usesOutsideVendor || form.vendorId)) {
      void openExistingRepairOrder(existingRepairOrderToOpen.id);
      return;
    }
    if (inventoryUnitRequired && selectedVehicle) {
      if (!saveInventoryReturnDraft()) {
        setNotice("Your check-in could not be saved in this browser. Keep this tab open and use the Inventory Establishment link in a new tab, then return here.");
        return;
      }
      window.location.assign(inventoryEstablishmentHref);
      return;
    }
    if (!ready) {
      runNextRequiredAction();
      return;
    }
    formRef.current?.requestSubmit();
  }

  function resetVehicleIdentityPreview() {
    if (vehicleIdentityRequest.current) {
      vehicleIdentityRequest.current = null;
      setVehicleIdentityBusy(false);
    }
    setVehicleIdentityPreview(null);
    setVehicleIdentityConfirmed(false);
    setVehicleOdometer("");
    setVehicleQuickDetails({ color: "", make: "", model: "", year: "" });
  }

  async function decodeVehicleForIntake() {
    if (vehicleIdentityBusy || vehicleIdentityRequest.current) return;
    if (!arrivalQueryIsVin) {
      setVehicleAddOpen(true);
      arrivalSearchRef.current?.focus();
      setNotice("Enter the complete 17-character VIN. Letters I, O, and Q are not valid VIN characters.");
      return;
    }
    if (localVinMatch) {
      chooseVehicle(localVinMatch.id);
      setVehicleAddOpen(false);
      setNotice("The VIN already exists in local records and was selected for this intake.");
      return;
    }
    const request = { vin: normalizedArrivalVin };
    vehicleIdentityRequest.current = request;
    setVehicleIdentityBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/inventory-console/workflows/add-vehicle/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lookupType: "VIN", vin: normalizedArrivalVin }) });
      const body = await response.json().catch(() => ({}));
      if (vehicleIdentityRequest.current !== request) return;
      if (!response.ok || !body.identity) throw new Error(body.error ?? "VIN could not be decoded and validated.");
      const preview = body as VehicleIdentityPreview;
      if (preview.potentialDuplicate) {
        const existing = preview.potentialDuplicate;
        setVehicleRecords((records) => records.some((record) => record.id === existing.id) ? records : [...records, existing]);
        chooseVehicle(existing.id);
        setVehicleAddOpen(false);
        resetVehicleIdentityPreview();
        setNotice("The VIN already belongs to an existing canonical vehicle. That vehicle was selected; no duplicate was created.");
        return;
      }
      if (!preview.decode) {
        setVehicleIdentityPreview(preview);
        setVehicleQuickDetails({ color: "", make: "", model: "", year: "" });
        setVehicleIdentityConfirmed(false);
        setVehicleAddOpen(true);
        setNotice("VIN and duplicate checks passed. Automatic decoding is unavailable; enter the vehicle details below.");
        return;
      }
      setVehicleIdentityPreview(preview);
      setVehicleQuickDetails({ color: "", make: preview.decode.decoded.make, model: preview.decode.decoded.model, year: String(preview.decode.decoded.modelYear) });
      setVehicleIdentityConfirmed(false);
      setVehicleAddOpen(true);
      setNotice("VIN decoded. Confirm the vehicle and odometer to add it to the canonical registry and continue this intake.");
    } catch (error) {
      if (vehicleIdentityRequest.current !== request) return;
      resetVehicleIdentityPreview();
      setNotice(error instanceof TypeError ? "The intake server could not be reached. Your VIN is still entered. Reconnect to the server and retry so the duplicate check can finish safely." : error instanceof Error ? error.message : "VIN could not be decoded and validated.");
    } finally {
      if (vehicleIdentityRequest.current === request) {
        vehicleIdentityRequest.current = null;
        setVehicleIdentityBusy(false);
      }
    }
  }

  async function createAndSelectDecodedVehicle() {
    if (!vehicleIdentityPreview?.identity?.vin || !vehicleIdentityConfirmed || !vehicleOdometer || !vehicleQuickDetails.year || !vehicleQuickDetails.make.trim() || !vehicleQuickDetails.model.trim()) {
      setNotice("Confirm the decoded vehicle and enter its current odometer before adding it.");
      return;
    }
    setVehicleIdentityBusy(true);
    setNotice("");
    try {
      const decoded = vehicleIdentityPreview.decode?.decoded;
      const response = await fetch(SERVICE_INTAKE_VEHICLE_CREATE_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildServiceIntakeVehicleCommand({ color: vehicleQuickDetails.color, decoded, description: form.concernSummary, idempotencyKey: crypto.randomUUID(), locationId: form.locationId, make: vehicleQuickDetails.make, manualDecodeAcknowledged: Boolean(vehicleIdentityPreview.decodeUnavailable && vehicleIdentityConfirmed), model: vehicleQuickDetails.model, odometer: vehicleOdometer, odometerUnit: vehicleOdometerUnit, relationship: isDealershipInventory ? "DEALERSHIP_INVENTORY" : "CUSTOMER_VEHICLE", vin: vehicleIdentityPreview.identity.vin, year: vehicleQuickDetails.year })),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.result?.id) throw new Error(body.error ?? "Vehicle could not be added.");
      if (body.result.duplicateReviewId) {
        setNotice("A possible identity match was found while creating the vehicle. It was routed to duplicate review and was not selected for intake.");
        return;
      }
      const vehicle = {
        id: String(body.result.id),
        color: vehicleQuickDetails.color.trim() || null,
        make: vehicleQuickDetails.make,
        model: vehicleQuickDetails.model,
        specificationSnapshot: decoded ? { decodedAt: vehicleIdentityPreview.decode?.retrievedAt ?? new Date().toISOString(), provider: vehicleIdentityPreview.decode?.provider ?? "NHTSA_VPIC", specifications: decoded, warnings: vehicleIdentityPreview.decode?.warnings ?? [] } : null,
        vehicleNumber: String(body.result.vehicleNumber),
        version: Number(body.version ?? body.result.version ?? 1),
        vin: vehicleIdentityPreview.identity.vin,
        year: Number(vehicleQuickDetails.year),
      } satisfies ServiceIntakeOptions["vehicles"][number];
      setVehicleRecords((records) => records.some((record) => record.id === vehicle.id) ? records : [...records, vehicle]);
      update("vehicleId", vehicle.id);
      let relationshipLinked = true;
      if (isCustomerVehicle && form.customerId) {
        const relationshipResponse = await fetch(serviceIntakeVehicleRelationshipEndpoint(vehicle.id), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ customerId: form.customerId, effectiveFrom: new Date().toISOString(), expectedVersion: Number(body.version ?? body.result.version ?? 1), idempotencyKey: crypto.randomUUID(), locationId: form.locationId, reason: "Link the newly created service vehicle to the intake customer.", relationshipType: "SERVICE_ONLY", sourceCode: "SERVICE_INTAKE" }) });
        relationshipLinked = relationshipResponse.ok;
      }
      setArrivalQuery("");
      setVehicleAddOpen(false);
      resetVehicleIdentityPreview();
      setNotice(relationshipLinked ? "Vehicle added to the canonical registry and selected. Continue the intake below." : "Vehicle added and selected. Its customer relationship still requires review.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Vehicle could not be added.");
    } finally {
      setVehicleIdentityBusy(false);
    }
  }

  async function createCustomer() {
    if (!newCustomer.displayName.trim()) {
      setCustomerDrawerMessage("Enter the customer's name before creating the record.");
      return;
    }

    if (!newCustomer.phoneNumber.trim() && !newCustomer.email.trim()) {
      setCustomerDrawerMessage("Enter a phone number or email so the customer can be matched and contacted.");
      return;
    }

    setBusy(true);
    setNotice("");
    setCustomerDrawerMessage("Saving customer...");
    try {
      const response = await fetch("/api/service-intake/customers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...newCustomer, locationId: form.locationId }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.customer) throw new Error(body.error ?? "Customer could not be created.");
      const customer = body.customer as ServiceIntakeOptions["customers"][number];
      setCustomerRecords((records) => records.some((record) => record.id === customer.id) ? records : [...records, customer]);
      update("customerId", customer.id);
      setDrawer(null);
      setNewCustomer({ address: "", displayName: "", email: "", phoneNumber: "", preferredContactMethod: "PHONE" });
      setCustomerDrawerMessage("");
      setNotice(body.duplicate ? "An existing matching customer was selected; no duplicate was created." : "Customer created and selected for this intake.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Customer could not be created.";
      setCustomerDrawerMessage(message);
      setNotice(message);
    } finally {
      setBusy(false);
    }
  }

  async function saveTechnicianToRepairOrder(repairOrderId: string) {
    const assignmentResponse = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/technician-assignment`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idempotencyKey: crypto.randomUUID(),
        reason: "Carry the explicitly selected intake technician onto the matched Repair Order.",
        technicianUserId: form.ownerUserId,
      }),
    });
    const assignmentBody = await assignmentResponse.json().catch(() => ({}));
    if (!assignmentResponse.ok) throw new Error(assignmentBody.error ?? "The Repair Order was found, but its technician assignment could not be saved.");
  }

  async function createRepairVendor() {
    if (newRepairVendor.name.trim().length < 2) {
      setNotice("Enter the outside vendor name before saving.");
      return;
    }
    setVendorBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/repair-vendors", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...newRepairVendor, idempotencyKey: crypto.randomUUID(), name: newRepairVendor.name.trim(), reason: "Add a reusable outside vendor without leaving Service Advisor intake." }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.result?.id) throw new Error(body.error ?? "The outside vendor could not be added.");
      const vendor = { defaultLeadDays: newRepairVendor.defaultLeadDays, id: body.result.id as string, name: newRepairVendor.name.trim(), vendorType: newRepairVendor.vendorType };
      setRepairVendorRecords((records) => [...records, vendor].sort((left, right) => left.name.localeCompare(right.name)));
      update("vendorId", vendor.id);
      setNewRepairVendor({ defaultLeadDays: 3, name: "", vendorType: "BODY_SHOP" });
      setVendorCreateOpen(false);
      setNotice(`${vendor.name} was added and selected for this repair order.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The outside vendor could not be added.");
    } finally {
      setVendorBusy(false);
    }
  }

  async function saveOutsideVendorToRepairOrder(repairOrderId: string) {
    if (!selectedVendor) throw new Error("Select an active outside vendor before continuing.");
    const response = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrderId)}/vendor-work`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "CREATE",
        approvalStatus: "NEEDS_DOCUMENTATION",
        approvedAmountCents: null,
        currentLocation: plannedOutsideVendor ? "Physical location not confirmed" : selectedVendor.name,
        customerVisibleSummary: plannedOutsideVendor ? `Outside work planned with ${selectedVendor.name}. Actual vendor receipt is not confirmed.` : `The vehicle is with ${selectedVendor.name} for outside repair work. We are monitoring progress and the expected return.`,
        directFromSource: form.vendorDirectFromSource,
        ...((earlyReconPath || plannedOutsideVendor) && selectedInventoryUnit ? { earlyReconInventoryUnitId: selectedInventoryUnit.id } : {}),
        estimateAmountCents: null,
        evidence: [],
        expectedReturnAt: new Date(form.vendorExpectedReturnAt).toISOString(),
        idempotencyKey: crypto.randomUUID(),
        internalNotes: `Outside vendor route selected during intake by ${selectedOwner?.name ?? "the accountable advisor"}.`,
        keysCustodian: plannedOutsideVendor ? "Not confirmed" : "Vendor",
        lastUpdateSummary: plannedOutsideVendor ? `Outside work planned with ${selectedVendor.name}; awaiting actual delivery.` : form.vendorDirectFromSource ? `Vehicle sent directly from ${form.vendorSentFrom} to ${selectedVendor.name}.` : `Vehicle sent to ${selectedVendor.name}.`,
        nextAction: plannedOutsideVendor ? "Arrange transport and confirm actual vendor receipt." : "Confirm vendor estimate, approval documentation, and expected return.",
        nextFollowUpAt: new Date(Math.min(new Date(form.vendorExpectedReturnAt).getTime(), new Date().getTime() + 4 * 60 * 60_000)).toISOString(),
        occurredAt: new Date().toISOString(),
        reason: form.vendorDirectFromSource ? "Route dealership inventory directly from its source to the selected outside vendor." : "Route the repair order to the selected outside vendor.",
        scope: effectiveVendorScope,
        plannedOutsideVendor,
        sentAt: plannedOutsideVendor ? null : new Date(form.arrivedAt).toISOString(),
        sentFrom: form.vendorSentFrom.trim() || (form.vendorDirectFromSource ? "Auction/source" : "Dealership"),
        status: plannedOutsideVendor ? "SCHEDULED" : "AT_VENDOR",
        supplementalAmountCents: null,
        transportMethod: form.transportMode === "TOW" ? "Tow / carrier" : form.transportMode.replaceAll("_", " ").toLocaleLowerCase(),
        vendorId: selectedVendor.id,
        vendorName: selectedVendor.name,
        workType: selectedVendor.vendorType,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? "The outside vendor route could not be saved.");
    if (body.duplicate && body.result?.vendorName !== selectedVendor.name) throw new Error("A different active vendor is already assigned. Open the existing order to review it.");
  }

  async function openExistingRepairOrder(repairOrderId: string) {
    if (earlyReconPath) {
      window.location.assign(repairReviewHref(repairOrderId, undefined, { workflow: "shop", returnTo }));
      return;
    }
    if (sourceHandoff) {
      await linkHandoffOrder(repairOrderId);
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      if (customerCheckIn) {
        const order = repairOrderRecords.find(candidate => candidate.id === repairOrderId);
        if (!order) throw new Error("The existing repair order could not be found. Search for the vehicle again.");
        if (order.customer?.id !== form.customerId || order.vehicle.id !== form.vehicleId || order.locationId !== form.locationId || order.closedAt || order.origin !== "CUSTOMER_REPAIR") throw new Error("Select the customer and vehicle on the existing active repair order before continuing.");
        const concern = form.concernSummary.trim();
        const recordedConcern = Boolean(concern && order.serviceVisit.concernSummary.trim() !== concern);
        if (initialAppointmentId) {
          if (!appointmentArrivalConfirmed || !isActualArrivalTime(form.arrivedAt)) throw new Error("Confirm actual arrival for this appointment before linking it to the active RO.");
          if (!concern) throw new Error("Confirm the appointment concern first.");
          const readiness = await evaluateReadiness();
          const appointment = readiness?.appointment;
          if (appointment?.id !== initialAppointmentId) throw new Error("The appointment no longer matches this intake. Return to Appointments and review it.");
          if (appointment.attendanceStatus === "EXPECTED") {
            const key = `service-intake-check-in-${appointment.id}-${crypto.randomUUID()}`;
            const response = await fetch("/api/appointments/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ appointmentId: appointment.id, commandType: "CHECK_IN", correlationId: key, expectedAppointmentVersion: appointment.expectedVersion, idempotencyKey: key, payload: {} }) });
            const body = await response.json().catch(() => ({}));
            if (!response.ok || !body.accepted) throw new Error(body.error ?? "The appointment could not be checked in.");
          }
        }
        if (recordedConcern || initialAppointmentId) {
          const payload = { action: "RECORD_ADDITIONAL_INTAKE_CONCERN", customerId: form.customerId, vehicleId: form.vehicleId, concern, expectedVersion: order.version, ...(initialAppointmentId ? { appointmentId: initialAppointmentId } : {}) };
          const signature = JSON.stringify([order.id, payload]);
          if (concernSubmission.current?.signature !== signature) concernSubmission.current = { signature, key: crypto.randomUUID() };
          const response = await fetch("/api/repair-orders/" + encodeURIComponent(order.id), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, idempotencyKey: concernSubmission.current.key }) });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body.error ?? "The additional concern could not be saved. Retry without changing the information.");
        }
        clearDraft();
        setCreated({ id: order.id, repairOrderNumber: order.repairOrderNumber, reused: true, recordedConcern });
        return;
      }
      if (usesOutsideVendor && !isCustomerVehicle && !plannedOutsideVendor) await saveOutsideVendorToRepairOrder(repairOrderId);
      else if (!usesOutsideVendor && form.ownerUserId) {
        try {
          await saveTechnicianToRepairOrder(repairOrderId);
        } catch (error) {
          console.warn("Existing repair order opened before technician assignment could be saved.", error);
        }
      }
      const completionLinks = buildServiceIntakeCompletionLinks(repairOrderId, returnTo);
      clearDraft();
      window.location.assign(reviewWorkbench ? repairReviewHref(repairOrderId) : isAutobodyReturn(returnTo) ? completionLinks.returnHref : usesOutsideVendor ? completionLinks.repairWorkbenchHref : completionLinks.laborGuideHref);
    } catch (error) {
      setCheckInError(error instanceof Error ? error.message : "The repair order could not be opened.");
    } finally {
      setBusy(false);
    }
  }

  async function linkHandoffOrder(repairOrderId: string) {
    if (!sourceHandoff || !form.customerId || !form.vehicleId) {
      setNotice("Select and confirm the customer and vehicle before linking an order.");
      return;
    }
    if (!window.confirm("Does this open repair order cover the reported concerns for this visit?")) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(sourceHandoff.taskId)}/service-handoff`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "link", repairOrderId, requestToken: sourceHandoff.requestToken,
          vehicleId: form.vehicleId, customerId: form.customerId, confirmSameVisit: true
        })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      clearDraft();
      window.location.assign(buildServiceIntakeCompletionLinks(body.result.id, returnTo).repairWorkbenchHref);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The repair order link could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function closeDuplicateRepairOrder(repairOrder: ServiceIntakeOptions["repairOrders"][number]) {
    const keepOrder = openVehicleOrders.find((order) => order.id !== repairOrder.id) ?? null;
    if (!keepOrder) {
      setNotice("Keep at least one open RO for this vehicle before closing a duplicate.");
      return;
    }
    const confirmed = window.confirm(`Close ${repairOrder.repairOrderNumber} as a duplicate and keep ${keepOrder.repairOrderNumber}? This removes it from active work but keeps the audit history.`);
    if (!confirmed) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(`/api/repair-orders/${encodeURIComponent(repairOrder.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "CLOSE_DUPLICATE",
          duplicateOfRepairOrderId: keepOrder.id,
          expectedVersion: repairOrder.version,
          idempotencyKey: crypto.randomUUID(),
          reason: `Close ${repairOrder.repairOrderNumber} as a duplicate of ${keepOrder.repairOrderNumber} from service intake.`,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "Duplicate repair order could not be closed.");
      setRepairOrderRecords((records) => records.map((record) => record.id === repairOrder.id ? { ...record, closedAt: new Date().toISOString(), operatingState: "CLOSED", stage: "CANCELLED" } : record));
      setNotice(`${repairOrder.repairOrderNumber} was closed as a duplicate. Continue with ${keepOrder.repairOrderNumber}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Duplicate repair order could not be closed.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setCheckInError("");
    if (initialAppointmentId && (!appointmentArrivalConfirmed || !isActualArrivalTime(form.arrivedAt) || form.customerId !== initialCustomerId || form.vehicleId !== initialVehicleId || form.locationId !== initialLocationId || form.vehicleRelationship !== "CUSTOMER_VEHICLE")) {
      setCheckInError("Confirm actual arrival and the original appointment customer, vehicle and location before check-in.");
      return;
    }
    if (customerCheckIn && openVehicleOrders.length) {
      if (form.customerId && existingRepairOrderToOpen && form.concernSummary.trim() && !conflictingOpenOrder) await openExistingRepairOrder(existingRepairOrderToOpen.id);
      else setCheckInError("Review the existing active RO and confirm the matching customer and location before recording additional work.");
      return;
    }
    if (earlyReconPath && !usesOutsideVendor && !earlyArrivalConfirmed) {
      setCheckInError("Confirm actual arrival before recording vehicle custody. To plan future work, use the recon appointment.");
      return;
    }
    if ((earlyReconPath || isDealershipInventory && usesOutsideVendor) && !plannedOutsideVendor && !isActualArrivalTime(form.arrivedAt)) {
      setCheckInError("Enter the actual arrival time before recording custody.");
      return;
    }
    if (inventoryUnitRequired) {
      runNextRequiredAction();
      return;
    }
    if (isDealershipInventory && usesOutsideVendor && (!selectedVendor || !effectiveVendorScope || !form.vendorSentFrom.trim() || !form.vendorExpectedReturnAt || new Date(form.vendorExpectedReturnAt) <= (plannedOutsideVendor ? new Date() : new Date(form.arrivedAt)))) {
      setCheckInError("Select the vendor, enter the work and dispatch origin, and choose an expected return after the planned or actual arrival.");
      return;
    }
    if (!ready && !retryVendorOrderId) {
      setNotice("Complete the required check-in items before creating the repair order.");
      return;
    }
    setBusy(true);
    setNotice("");
    const structuredNotes = [
      form.onset && `Onset: ${form.onset}`,
      form.frequency && `Frequency: ${form.frequency}`,
      form.warningIndicators && `Warning indicators: ${form.warningIndicators}`,
      form.urgency && `Advisor urgency: ${form.urgency}`,
      isCustomerVehicle && usesOutsideVendor && selectedVendor &&
        `Planned outside vendor: ${selectedVendor.name}. Requested scope: ${effectiveVendorScope}`,
      form.intakeNotes.trim(),
    ].filter(Boolean).join("\n");
    try {
      if ((earlyReconPath || plannedOutsideVendor) && usesOutsideVendor && retryVendorOrderId) {
        await saveOutsideVendorToRepairOrder(retryVendorOrderId);
        clearDraft();
        window.location.assign(repairReviewHref(retryVendorOrderId, undefined, { workflow: "shop", returnTo }));
        return;
      }
      const freshReadiness = isDealershipInventory ? null : await evaluateReadiness();
      if (isCustomerVehicle && !freshReadiness) throw new Error("A current service-readiness evaluation is required before check-in.");
      const appointment = freshReadiness?.appointment ?? null;
      if (initialAppointmentId && appointment?.id !== initialAppointmentId) throw new Error("The selected appointment is no longer eligible. Return to Appointments and review it before check-in.");
      if (sourceHandoff && appointment && appointment.id !== handoffAppointmentId) {
        throw new Error("Select the correct appointment before accepting this Service handoff.");
      }
      if (sourceHandoff && appointment && appointment.attendanceStatus !== "CHECKED_IN") {
        throw new Error("Check in the matched appointment from Appointments, then return here to finish the handoff.");
      }
      if (appointment && appointment.attendanceStatus === "EXPECTED") {
        const commandKey = `service-intake-check-in-${appointment.id}-${crypto.randomUUID()}`;
        const appointmentResponse = await fetch("/api/appointments/commands", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ appointmentId: appointment.id, commandType: "CHECK_IN", correlationId: commandKey, expectedAppointmentVersion: appointment.expectedVersion, idempotencyKey: commandKey, payload: {} }) });
        const appointmentBody = await appointmentResponse.json().catch(() => ({}));
        if (!appointmentResponse.ok || !appointmentBody.accepted) throw new Error(appointmentBody.error ?? appointmentBody.execution?.rejectionReasons?.join(" ") ?? "The matched appointment could not be checked in.");
      }
      const response = await fetch("/api/service-intake/repair-orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(sourceHandoff ? { sourceTaskId: sourceHandoff.taskId, requestToken: sourceHandoff.requestToken } : {}),
          appointmentId: appointment?.id ?? null,
          arrivedAt: plannedOutsideVendor ? null : new Date(form.arrivedAt).toISOString(),
          plannedOutsideVendor,
          concernSummary: form.concernSummary,
          consentReference: form.consentReference || null,
          consentStatus: form.consentStatus,
          consentedAt: form.consentedAt ? new Date(form.consentedAt).toISOString() : null,
          customerId: isDealershipInventory || appointment ? null : form.customerId,
          idempotencyKey: crypto.randomUUID(),
          intakeNotes: structuredNotes || null,
          intakeSource: isDealershipInventory ? "INVENTORY_RECON" : appointment ? "APPOINTMENT" : "WALK_IN",
          inventoryUnitId: isDealershipInventory ? selectedInventoryUnit!.id : null,
          keyTag: plannedOutsideVendor ? null : form.keyTag || null,
          keysReceivedCount: plannedOutsideVendor ? 0 : form.keysReceivedCount,
          locationId: checkInLocationId,
          nextAction: plannedOutsideVendor ? "Arrange transport and confirm actual vendor receipt." : form.nextAction,
          operatingState: plannedOutsideVendor ? "WAITING" : "ACTIVE",
          ownerUserId: form.ownerUserId,
          promisedAt: form.promisedAt ? new Date(form.promisedAt).toISOString() : null,
          promiseNotes: form.promiseNotes || null,
          readinessSnapshotId: freshReadiness?.snapshotId ?? null,
          reason: isDealershipInventory
            ? "Create internal dealership recon linked to its canonical inventory unit with concern, custody, owner, and target."
            : appointment
            ? "Create governed appointment service intake with attributable customer, vehicle, concern, custody, and readiness facts."
            : "Create governed walk-in service intake with attributable customer, vehicle, concern, custody, and readiness facts.",
          stateReason: plannedOutsideVendor ? "Vendor planned; physical receipt not recorded." : null,
          targetAt: new Date(form.targetAt).toISOString(),
          transportMode: form.transportMode,
          vehicleId: appointment ? null : form.vehicleId,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "Vehicle check-in failed.");
      const result = body.result as { duplicateReason?: string; id: string; repairOrderNumber: string };
      const reused = body.duplicate === true;
      if (reused && customerCheckIn) {
        setCheckInError("An active repair order already exists. Your draft is retained. Reload intake to review the existing RO and record the additional concern explicitly.");
        persistDraft(serviceIntakeDraftKey);
        return;
      }
      if ((earlyReconPath || plannedOutsideVendor) && reused) {
        setCheckInError("A repair order is already open. Refresh this intake to resume an unfinished vendor plan or review the existing order.");
        return;
      }
      const vendorRouted = usesOutsideVendor && !isCustomerVehicle && (!sourceHandoff || !reused);
      if (vendorRouted) {
        if (earlyReconPath || plannedOutsideVendor) {
          setPendingVendorOrderId(result.id);
          persistDraft(serviceIntakeDraftKey, result.id);
          try { await saveOutsideVendorToRepairOrder(result.id); }
          catch (error) { throw new Error(`Repair order ${result.repairOrderNumber} was saved. Vendor custody was not confirmed. Retry the handoff or open the repair order. ${error instanceof Error ? error.message : ""}`); }
        } else await saveOutsideVendorToRepairOrder(result.id);
      }
      else if (reused && !sourceHandoff && !customerCheckIn) await saveTechnicianToRepairOrder(result.id);
      if (earlyReconPath || plannedOutsideVendor) {
        clearDraft();
        window.location.assign(repairReviewHref(result.id, undefined, { workflow: "shop", returnTo }));
        return;
      }
      setCreated({ ...result, reused, vendorRouted });
      if (reviewWorkbench && !customerCheckIn) window.location.assign(repairReviewHref(result.id));
      clearDraft();
      setNotice(reused ? `${result.repairOrderNumber} is the active synchronized card for this vehicle. It was opened and no duplicate was created.` : `${result.repairOrderNumber} was created as this vehicle's active repair card.`);
    } catch (error) {
      setCheckInError(error instanceof Error ? error.message : "Vehicle check-in failed.");
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    if (customerCheckIn) return <CustomerCheckInResult order={created} returnTo={returnTo} onReturnToIntake={() => { setCreated(null); setNotice(""); }} />;
    const completionLinks = buildServiceIntakeCompletionLinks(created.id, returnTo);
    return <section className="service-intake-shell service-intake-complete">
      <div className="sic-success-icon"><CheckCircle2 /></div>
      <p>{created.reused ? "Existing repair order found" : "Check-in complete"}</p>
      <h1>{created.repairOrderNumber}</h1>
      <span>{isDealershipInventory ? selectedInventoryUnit?.inventoryNumber ?? "Dealership inventory" : selectedCustomer?.displayName} · {selectedVehicle ? vehicleLabel(selectedVehicle) : "Vehicle"}</span>
      <div className="sic-success-summary"><strong>{created.reused ? "One synchronized vehicle card" : "Ready to estimate"}</strong><span>{created.reused ? "This VIN already had an open repair card, so all location, vendor, repair, QC, estimate, and handoff work stays on that record." : "The repair order is ready for diagnosis, Labor Guide estimate work, and customer authorization."}</span></div>
      <div className="sic-success-actions"><Link className="primary" href={completionLinks.laborGuideHref}>{isAutobodyReturn(returnTo) ? "Build autobody estimate" : "Build estimate in Labor Guide"} <ChevronRight /></Link><Link href={completionLinks.repairPlanningHref}>Open repair planning</Link><Link href={completionLinks.shopDispatchHref}>Open Shop Dispatch</Link>{returnTo ? <Link href={completionLinks.returnHref}>Return to source workspace</Link> : null}<Link href="/vehicles/recon-repair-advisor">Return to Recon / Repair Advisor</Link></div>
    </section>;
  }

  return <form className={`service-intake-shell sic-reference-v2 ${compact.intake} ${customerCheckIn ? compact.customerCheckIn : ""}`} data-service-intake noValidate onSubmit={submit} ref={formRef}>
    <header className="sic-header">
      <div>{showAdvisorReturn ? <BackToServiceAdvisorWorkspace className="advisor-return-link sic-advisor-return" /> : <Link className="sic-back-to-shop" href={returnTo ?? "/vehicles/recon-repair-advisor"}>{returnTo?.startsWith("/crm-next/deals") ? "← Back to repair deal" : isAutobodyReturn(returnTo) ? "← Back to autobody estimate" : returnTo?.startsWith("/recon-board/customer-shop") ? "← Back to Customer Shop" : returnTo ? "← Back to Labor Guide" : "← Back to Recon / Repair Advisor"}</Link>}<span className="sic-advisor-label">Advisor Workspace</span><i /><h1>Check In Vehicle</h1><span className="sic-governed"><ShieldCheck />Governed intake</span></div>
      {!customerCheckIn && <div className="sic-header-state"><ShieldCheck /><span><strong>Governed intake</strong>Canonical records, policy gates, and audit history are enforced.</span></div>}
    </header>

    {!customerCheckIn && <nav aria-label="Check-in progress" className="sic-progress">
      <span className="active"><b>1</b><i>Find Arrival</i></span><em /><span><b>2</b><i>{isDealershipInventory ? "Ownership & Custody" : "Appointment & Capacity"}</i></span><em /><span><b>3</b><i>{isDealershipInventory ? "Repair Scope" : "Customer Concern"}</i></span><em /><span><b>4</b><i>Authorization &amp; Handoff</i></span>
    </nav>}

    {notice ? <div className={manualDecodeNotice ? "sic-notice warning" : noticeIsError ? "sic-notice error" : "sic-notice"} role="status">{manualDecodeNotice ? <AlertTriangle /> : <ClipboardCheck />}{notice}{manualDecodeNotice ? <button type="button" onClick={() => { vehicleAddSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); vehicleAddSectionRef.current?.querySelector<HTMLInputElement>(".sic-quick-identity-fields input")?.focus({ preventScroll: true }); }}>Enter vehicle details</button> : null}</div> : null}

    <div className="sic-layout">
      <main className="sic-main">
        <section className="sic-card sic-identity sic-find-arrival">
          {initialAppointmentId ? <header><div><h2>Appointment {initialAppointmentNumber}</h2><p>Customer, vehicle and location retained from the scheduled visit. Confirm actual arrival before creating or updating a repair order.</p></div></header> : earlyReconPath ? <header><div><h2>Inventory vehicle</h2><p>Record actual shop or vendor arrival here. The receiving checklist remains open separately.</p></div></header> : <>
          <header><span>1</span><div><h2>{isDealershipInventory ? "Find Dealership Vehicle or Inventory Unit" : "Find Customer, Vehicle, or Appointment"}</h2><p>{isDealershipInventory ? "Search canonical vehicle and inventory records before creating internal recon work. No customer is required." : "Search canonical records before creating work. No match? Create the missing record without leaving intake."}</p></div></header>
          <section className="sic-relationship-intent" aria-label="Vehicle relationship to dealership"><div><small>First, identify the relationship</small><strong>Who is this vehicle being handled for?</strong></div><div><button className={isCustomerVehicle ? "active" : ""} onClick={() => chooseVehicleRelationship("CUSTOMER_VEHICLE")} type="button"><UserRound /><span><b>Customer vehicle</b><small>Customer required</small></span></button><button className={isDealershipInventory ? "active inventory" : ""} onClick={() => chooseVehicleRelationship("DEALERSHIP_INVENTORY")} type="button"><CarFront /><span><b>Dealership inventory</b><small>No customer required</small></span></button><button className={form.vehicleRelationship === "TRADE_ACQUISITION" ? "active" : ""} onClick={() => chooseVehicleRelationship("TRADE_ACQUISITION")} type="button"><ClipboardCheck /><span><b>Trade / acquisition</b><small>Appraisal required</small></span></button><button className={form.vehicleRelationship === "OWNERSHIP_UNCONFIRMED" ? "active" : ""} onClick={() => chooseVehicleRelationship("OWNERSHIP_UNCONFIRMED")} type="button"><ShieldAlert /><span><b>Ownership unconfirmed</b><small>Document custody</small></span></button></div></section>
          {!canCompleteRelationshipIntake ? <div className="sic-relationship-route"><ShieldAlert /><div><strong>{form.vehicleRelationship === "TRADE_ACQUISITION" ? "Inventory cannot begin before governed acquisition" : "Ownership must be established before work is created"}</strong><span>{form.vehicleRelationship === "TRADE_ACQUISITION" ? "Continue through appraisal and financial acquisition; that workflow creates the eligible inventory unit once authority is confirmed." : "Record custody and ownership evidence. Do not create a customer or dealership inventory record merely to bypass this decision."}</span></div><Link href={form.vehicleRelationship === "TRADE_ACQUISITION" ? acquisitionHref : selectedVehicle ? `/vehicles/360/${selectedVehicle.id}` : "/vehicles"}>{form.vehicleRelationship === "TRADE_ACQUISITION" ? "Continue to Acquisition Review" : "Open Vehicle Records"}</Link></div> : null}
          <div className="sic-arrival-search"><Search /><input aria-label={isDealershipInventory ? "Find dealership vehicle or inventory unit" : "Find customer, vehicle, or appointment"} onChange={(event) => { setArrivalMode("search"); setArrivalQuery(event.target.value); setVehicleAddOpen(false); resetVehicleIdentityPreview(); }} onKeyDown={(event) => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") { event.preventDefault(); void runArrivalSearch(); } else if (event.key === "Tab" && !event.shiftKey && arrivalQueryIsVin && vehicleIdentityPreview?.identity?.vin !== normalizedArrivalVin) { void runArrivalSearch(); } }} placeholder={isDealershipInventory ? "Search VIN, stock number, inventory number, plate, make, or model..." : "Search name, phone, email, VIN, plate, appointment, or RO..."} ref={arrivalSearchRef} type="search" value={arrivalQuery} /><button disabled={vehicleIdentityBusy} onClick={() => void runArrivalSearch()} type="button"><Search />{vehicleIdentityBusy ? "Searching…" : "Search"}</button></div>
          <section className="sic-vehicle-identity-intelligence" aria-label="Vehicle identity intelligence"><header><Search /><div><small>Vehicle Identity Intelligence</small><strong>Search, decode, and duplicate guard are always available at intake.</strong><span>{isDealershipInventory ? "Use this before opening internal recon so the shop receives the correct inventory unit." : "Use this before creating customer work so the shop receives the correct customer and vehicle."}</span></div></header><div>{identityIntelligenceRows.map((row) => <article className={row.ready ? "ready" : ""} key={row.key}>{row.ready ? <CheckCircle2 /> : <AlertTriangle />}<span><b>{row.label}</b>{row.value}</span></article>)}</div></section>
          <div className="sic-arrival-actions"><div>{isCustomerVehicle ? <><button onClick={() => { setArrivalQuery(""); setArrivalMode("today"); setVehicleAddOpen(false); resetVehicleIdentityPreview(); }} type="button"><CalendarDays />Today&apos;s Arrivals</button><button onClick={() => { setArrivalQuery(""); setArrivalMode("recent"); setVehicleAddOpen(false); resetVehicleIdentityPreview(); }} type="button"><UserRound />Recent Customers</button><button onClick={() => { setArrivalMode("search"); setArrivalQuery(""); setVehicleAddOpen(false); resetVehicleIdentityPreview(); setNotice("Walk-in intake selected. Find or add the customer and vehicle to continue."); }} type="button">Walk-In</button></> : <span className="sic-internal-intake-label"><CarFront />Internal dealership inventory intake</span>}<button onClick={() => { update("transportMode", "TOW"); setNotice("Tow-in selected. Capture the vehicle, keys, and custody facts before check-in."); }} type="button"><CarFront />Tow-In</button></div><div>{isCustomerVehicle ? <button className="create" onClick={() => { setCustomerDrawerMessage(""); setDrawer("customer"); }} type="button"><Plus />Add New Customer</button> : null}<button className="create" onClick={() => { setVehicleAddOpen(true); if (arrivalQueryIsVin) void decodeVehicleForIntake(); else { arrivalSearchRef.current?.focus(); setNotice("Search the local database first, then enter the complete VIN if the vehicle is not found."); } }} type="button"><Plus />Add New Vehicle</button></div></div>
          {arrivalQuery || arrivalMode !== "search" ? <div className="sic-arrival-results" role="listbox" aria-label="Arrival search results">
            {isCustomerVehicle ? arrivalMatches.appointments.map((appointment) => <button key={appointment.id} onClick={() => chooseAppointment(appointment)} type="button"><CalendarClock /><span><strong>{appointment.appointmentNumber} · {appointment.title}</strong><small>{appointment.participants[0]?.customer?.displayName ?? "Customer"} · {appointment.vehicles[0] ? vehicleLabel(appointment.vehicles[0].vehicle) : "Vehicle not linked"}</small></span><b>Appointment</b></button>) : null}
            {isCustomerVehicle ? arrivalMatches.customers.map((customer) => <button key={customer.id} onClick={() => chooseCustomer(customer.id)} type="button"><UserRound /><span><strong>{customer.displayName}</strong><small>{customer.phoneNumber ?? customer.email ?? customer.customerNumber ?? "Canonical customer"}</small></span><b>Customer</b></button>) : null}
            {isDealershipInventory ? arrivalMatches.inventoryUnits.map((unit) => <button className="exact-vin-match" key={unit.id} onClick={() => { setForm((current) => ({ ...current, inventoryUnitId: unit.id, locationId: unit.locationId, vehicleId: unit.vehicle.id })); setArrivalQuery(""); setNotice(`Inventory unit ${unit.inventoryNumber} and its canonical vehicle were selected for internal recon.`); }} type="button"><ClipboardCheck /><span><strong>{unit.inventoryNumber} · {vehicleLabel(unit.vehicle)}</strong><small>{unit.vehicle.vin ?? unit.vehicle.stockNumber ?? "Active inventory unit"}</small></span><b>Inventory Unit</b></button>) : null}
            {arrivalMatches.repairOrders.flatMap((order) => [<Link href={`/vehicles/repair-workbench?repairOrderId=${order.id}`} key={order.id}><ClipboardCheck /><span><strong>{order.repairOrderNumber} · {vehicleLabel(order.vehicle)}</strong><small>{order.customer?.displayName ?? "Internal vehicle"} · {order.vehicle.vin ?? "VIN not recorded"} · {order.vehicle.color ?? "Color not recorded"} · {order.closedAt ? `Previous service · ${new Date(order.openedAt).toLocaleDateString()}` : order.stage.replaceAll("_", " ")}</small></span><b>{order.closedAt ? "View History" : "Open Workbench"}</b></Link>, ...(isCustomerVehicle && order.origin === "CUSTOMER_REPAIR" && order.customer?.id ? [<Link key={order.id+":intake"} href={`/vehicles/repair-orders?${new URLSearchParams({intakeSource:"WALK_IN",fromOrderId:order.id,...(returnTo?{returnTo}:{})})}`}><Plus /><span><strong>{order.closedAt ? "New intake for this vehicle" : "Resume / add concern"}</strong><small>{order.repairOrderNumber} · {vehicleLabel(order.vehicle)}</small></span><b>Intake</b></Link>] : [])])}
            {arrivalMatches.vehicles.map((vehicle) => { const exactVinMatch = arrivalQueryIsVin && vehicle.vin?.toUpperCase().replace(/[^A-Z0-9]/g, "") === normalizedArrivalVin; return <button className={exactVinMatch ? "exact-vin-match" : ""} key={vehicle.id} onClick={() => chooseVehicle(vehicle.id)} type="button"><CarFront /><span><strong>{vehicleLabel(vehicle)}</strong><small>{vehicle.vin ?? vehicle.licensePlate ?? "Canonical vehicle"}</small></span><b>{exactVinMatch ? "Exact VIN Match" : "Vehicle"}</b></button>; })}
            {!arrivalMatches.appointments.length && !arrivalMatches.customers.length && !arrivalMatches.inventoryUnits.length && !arrivalMatches.repairOrders.length && !arrivalMatches.vehicles.length ? <div className="sic-arrival-empty"><strong>No matching local record found</strong><span>{arrivalQueryIsVin ? "This VIN can be decoded and added below without leaving intake." : isCustomerVehicle ? "Add a customer now, or enter the complete VIN to identify and add a vehicle." : "Enter the complete VIN to identify and add the dealership vehicle."}</span>{!arrivalQueryIsVin ? <div>{isCustomerVehicle ? <button onClick={() => { setCustomerDrawerMessage(""); setNewCustomer((value) => ({ ...value, displayName: arrivalQuery.trim() })); setDrawer("customer"); }} type="button"><UserRound />Add New Customer</button> : null}<button onClick={() => { setArrivalQuery(""); setVehicleAddOpen(true); resetVehicleIdentityPreview(); window.requestAnimationFrame(() => { arrivalSearchRef.current?.focus(); arrivalSearchRef.current?.select(); }); setNotice("Enter the complete 17-character VIN, then press Tab or Search to check local records and decode the vehicle if needed."); }} type="button"><CarFront />Enter VIN to Add Vehicle</button></div> : null}</div> : null}
          </div> : null}
          {(vehicleAddOpen || arrivalQueryIsVin && !localVinMatch) ? <section className="sic-inline-vehicle-add" aria-label="Add vehicle from VIN" ref={vehicleAddSectionRef}>
            {!arrivalQueryIsVin ? <div className="sic-inline-vin-prompt"><CarFront /><div><strong>Enter the vehicle&apos;s VIN above</strong><span>The dealership database is searched first. A new vehicle can be decoded only after a complete 17-character VIN is entered.</span></div></div> : !vehicleIdentityPreview ? <div className="sic-inline-vin-prompt"><CarFront /><div><strong>VIN not found in local records</strong><span>{normalizedArrivalVin} — press Tab or Decode VIN to check NHTSA.</span></div><button disabled={vehicleIdentityBusy} onClick={() => void decodeVehicleForIntake()} type="button">{vehicleIdentityBusy ? "Decoding…" : "Decode VIN"}</button></div> : <div className="sic-decoded-vehicle">
              <header><CheckCircle2 /><div><small>{vehicleIdentityPreview.decode ? `Decoded by ${vehicleIdentityPreview.decode.provider}` : "VIN validated · manual details required"}</small><strong>{[vehicleQuickDetails.year, vehicleQuickDetails.make, vehicleQuickDetails.model, vehicleIdentityPreview.decode?.decoded.trim].filter(Boolean).join(" ") || "Enter year, make, and model"}</strong><span>VIN {vehicleIdentityPreview.identity?.vin}</span></div><button aria-label="Cancel vehicle addition" onClick={() => { setVehicleAddOpen(false); resetVehicleIdentityPreview(); }} type="button"><X /></button></header>
              <div className="sic-decoded-facts"><span><b>Body</b>{vehicleIdentityPreview.decode?.decoded.bodyClass || "Not reported"}</span><span><b>Engine</b>{[vehicleIdentityPreview.decode?.decoded.engineCylinders && `${vehicleIdentityPreview.decode.decoded.engineCylinders} cyl`, vehicleIdentityPreview.decode?.decoded.displacementLiters && `${vehicleIdentityPreview.decode.decoded.displacementLiters} L`].filter(Boolean).join(" · ") || "Not reported"}</span><span><b>Drive</b>{vehicleIdentityPreview.decode?.decoded.driveType || "Not reported"}</span><span><b>Fuel</b>{vehicleIdentityPreview.decode?.decoded.fuelTypePrimary || "Not reported"}</span></div>
              <div className="sic-quick-identity-fields"><label><span>Year</span><input inputMode="numeric" onChange={(event) => setVehicleQuickDetails((value) => ({ ...value, year: event.target.value.replace(/\D/g, "") }))} value={vehicleQuickDetails.year} /></label><label><span>Make</span><input onChange={(event) => setVehicleQuickDetails((value) => ({ ...value, make: event.target.value }))} value={vehicleQuickDetails.make} /></label><label><span>Model</span><input onChange={(event) => setVehicleQuickDetails((value) => ({ ...value, model: event.target.value }))} value={vehicleQuickDetails.model} /></label><label><span>Color</span><input onChange={(event) => setVehicleQuickDetails((value) => ({ ...value, color: event.target.value }))} placeholder="Example: White" value={vehicleQuickDetails.color} /></label><label><span>Current odometer <b>Required</b></span><input inputMode="numeric" onChange={(event) => setVehicleOdometer(event.target.value.replace(/\D/g, ""))} placeholder="Reading" value={vehicleOdometer} /></label><label><span>Unit</span><select onChange={(event) => setVehicleOdometerUnit(event.target.value as "KILOMETERS" | "MILES")} value={vehicleOdometerUnit}><option value="MILES">Miles</option><option value="KILOMETERS">Kilometers</option></select></label></div>
              <footer><label><input checked={vehicleIdentityConfirmed} onChange={(event) => setVehicleIdentityConfirmed(event.target.checked)} type="checkbox" /><span>{vehicleIdentityPreview.decodeUnavailable ? "I entered the correct vehicle details for this VIN." : "I confirm this is the vehicle being checked in."}</span></label><button disabled={vehicleIdentityBusy || !decodedVehicleReadyToCreate} onClick={() => void createAndSelectDecodedVehicle()} type="button">{vehicleIdentityBusy ? "Adding vehicle…" : "Confirm, Add & Select Vehicle"}</button></footer>
            </div>}
          </section> : null}
          </>}
          <div className="sic-selected-arrival">
            {isCustomerVehicle ? <article className={selectedCustomer ? "selected" : ""}><UserRound /><div><small>Customer</small><strong>{selectedCustomer?.displayName ?? "Select customer"}</strong><span>{selectedCustomer?.phoneNumber ?? selectedCustomer?.email ?? "Search or add a canonical customer"}</span></div>{selectedCustomer && !initialAppointmentId ? <button onClick={() => update("customerId", "")} type="button">Change</button> : null}</article> : <article className="selected inventory"><CarFront /><div><small>Relationship</small><strong>Dealership inventory</strong><span>Internal work · customer not required</span></div></article>}
            <article className={selectedVehicle ? "selected" : ""}><CarFront /><div><small>Vehicle</small><strong>{selectedVehicle ? vehicleLabel(selectedVehicle) : "Select vehicle"}</strong><span>{selectedVehicle ? [selectedVehicle.color, selectedVehicle.vin ?? selectedVehicle.licensePlate].filter(Boolean).join(" · ") || "Search or add a canonical vehicle" : "Search or add a canonical vehicle"}</span></div>{selectedVehicle && !earlyReconPath && !initialAppointmentId ? <button onClick={() => update("vehicleId", "")} type="button">Change</button> : null}</article>
            {isDealershipInventory ? <article className={selectedInventoryUnit ? "selected inventory" : ""}><ClipboardCheck /><div><small>Inventory unit</small><strong>{selectedInventoryUnit?.inventoryNumber ?? "Inventory unit required"}</strong><span>{selectedInventoryUnit ? "Active dealership inventory" : "Required before internal recon"}</span></div></article> : <article className={readiness?.appointment ? "selected appointment" : ""}><CalendarClock /><div><small>Appointment</small><strong>{readiness?.appointment?.appointmentNumber ?? "No appointment matched"}</strong><span>{readiness?.appointment?.startsAt ? new Date(readiness.appointment.startsAt).toLocaleString() : "Walk-in readiness will apply"}</span></div></article>}
          </div>
          {selectedVehicle ? <section className="sic-vehicle-color-editor" aria-label="Vehicle color">
            <label><span>Vehicle color</span><input onChange={(event) => setVehicleColorDraft(event.target.value)} placeholder="Example: White" value={vehicleColorDraft} /></label>
            <button disabled={vehicleColorBusy || !vehicleColorDraft.trim() || vehicleColorDraft.trim().toLocaleLowerCase() === String(selectedVehicle.color ?? "").trim().toLocaleLowerCase()} onClick={() => void saveSelectedVehicleColor()} type="button">{vehicleColorBusy ? "Saving color…" : selectedVehicle.color ? "Update color" : "Save color"}</button>
          </section> : null}
          {selectedVehicle ? <section className="sic-selected-vehicle-profile" aria-label="Decoded vehicle information">
            <header><div><small>Decoded vehicle information</small><strong>{[selectedVehicle.year, selectedVehicle.make, selectedVehicle.model, selectedVehicleDetails?.decoded.trim].filter(Boolean).join(" ") || selectedVehicle.vehicleNumber}</strong><span>{selectedVehicleDetails ? `${selectedVehicleDetails.provider} · ${selectedVehicleDetails.source === "STORED_SNAPSHOT" ? "saved canonical snapshot" : "refreshed for this intake"}${selectedVehicleDetails.retrievedAt ? ` · ${new Date(selectedVehicleDetails.retrievedAt).toLocaleDateString()}` : ""}` : "Checking available canonical specifications…"}</span></div><Link href={`/vehicles/360/${selectedVehicle.id}`}>Vehicle 360</Link></header>
            {selectedVehicleDetails ? <div className="sic-selected-vehicle-facts"><span><b>Series / trim</b>{[selectedVehicleDetails.decoded.series, selectedVehicleDetails.decoded.trim].filter(Boolean).join(" · ") || "Not reported"}</span><span><b>Body</b>{[selectedVehicleDetails.decoded.bodyClass, selectedVehicleDetails.decoded.cabType].filter(Boolean).join(" · ") || "Not reported"}</span><span><b>Engine</b>{[selectedVehicleDetails.decoded.engineCylinders && `${selectedVehicleDetails.decoded.engineCylinders} cylinder`, selectedVehicleDetails.decoded.displacementLiters && `${selectedVehicleDetails.decoded.displacementLiters} L`, selectedVehicleDetails.decoded.engineConfiguration].filter(Boolean).join(" · ") || "Not reported"}</span><span><b>Transmission</b>{selectedVehicleDetails.decoded.transmissionStyle || "Not reported"}</span><span><b>Drivetrain</b>{selectedVehicleDetails.decoded.driveType || "Not reported"}</span><span><b>Fuel</b>{selectedVehicleDetails.decoded.fuelTypePrimary || "Not reported"}</span></div> : <div className={selectedVehicleDetailsError ? "sic-vehicle-profile-status error" : "sic-vehicle-profile-status"}>{selectedVehicleDetailsLoading ? "Retrieving decoded vehicle information…" : selectedVehicleDetailsError || "No decoded specification snapshot is available for this vehicle."}</div>}
          </section> : null}
          {isDealershipInventory && selectedVehicle ? <section className="sic-inventory-link" aria-label="Dealership inventory requirement" ref={inventoryUnitSectionRef}>
            <header><ClipboardCheck /><div><small>Dealership inventory requirement</small><strong>{selectedInventoryUnit ? `Inventory unit ${selectedInventoryUnit.inventoryNumber} linked` : "Inventory unit required for internal recon"}</strong></div>{selectedInventoryUnit ? <Link href={`/vehicles/control-tower?inventoryUnitId=${selectedInventoryUnit.id}`}>Open inventory unit</Link> : null}</header>
            <div className="sic-inventory-linked" role={selectedInventoryUnit ? "status" : "alert"}>{selectedInventoryUnit ? <CheckCircle2 /> : <ShieldAlert />}<div><strong>{selectedInventoryUnit ? "Inventory source linked" : "Establish inventory before creating recon work"}</strong><span>{selectedInventoryUnit ? `Repairs will be linked to ${selectedInventoryUnit.inventoryNumber}.` : "Confirm acquisition for this selected vehicle. Its inventory cycle will be established and this check-in restored without selecting the vehicle again."}</span></div>{!selectedInventoryUnit ? <><Link href={inventoryEstablishmentHref} onClick={event => { if (!saveInventoryReturnDraft()) { event.preventDefault(); setNotice("Your check-in draft could not be saved. Keep this tab open and retry before leaving."); } }}>Continue to Inventory Establishment</Link><Link href={acquisitionHref} onClick={() => { saveInventoryReturnDraft(); }}>Review Acquisition</Link></> : null}</div>
            <Link href={`/prototype/inventory-intake?${new URLSearchParams({ vehicleId: selectedVehicle.id })}`} target="_blank" rel="noopener noreferrer">Try compact intake · New form for review</Link>
          </section> : null}
          {selectedVehicle && selectedVehicleDetails ? <section className="sic-safety-intelligence" aria-label="NHTSA safety and service intelligence">
            <header><ShieldAlert /><div><small>NHTSA safety &amp; service intelligence</small><strong>Advisory review for this intake</strong><span>{safetyIntelligence ? `${safetyIntelligence.model.year} ${safetyIntelligence.model.make} ${safetyIntelligence.model.model} · checked ${new Date(safetyIntelligence.retrievedAt).toLocaleString()}` : "Checking official model-level safety sources…"}</span></div><button disabled={safetyIntelligenceLoading} onClick={() => void loadSafetyIntelligence(true)} type="button"><RefreshCw />{safetyIntelligenceLoading ? "Checking…" : "Refresh"}</button></header>
            {safetyIntelligence ? <>
              <div className="sic-safety-boundary"><ShieldCheck /><div><strong>VIN verification required</strong><span>Campaigns below are model-level results, not confirmation of an open recall for this VIN.</span></div><button onClick={flagSafetyReview} type="button">Flag safety review</button><a href={safetyIntelligence.sourcePolicy.vinVerificationUrl} rel="noreferrer" target="_blank">Verify VIN with NHTSA</a></div>
              {safetyIntelligence.warnings.map((warning) => <p className="sic-safety-warning" key={warning}><AlertTriangle />{warning}</p>)}
              <div className="sic-safety-columns">
                <div className="sic-recall-list"><h3>Potential recall campaigns <b>{sourceCount(safetyIntelligence.coverage?.recallCampaigns, safetyIntelligence.sources?.recalls.status)}</b></h3><NhtsaSourceLabel source={safetyIntelligence.sources?.recalls} />{safetyIntelligence.recalls.length ? safetyIntelligence.recalls.slice(0, 6).map((recall) => <article className={recall.relevance === "CONCERN_MATCH" ? "concern-match" : ""} key={recall.campaignNumber}><div><span>{recall.parkIt || recall.parkOutside ? "Immediate safety review" : recall.relevance === "CONCERN_MATCH" ? "Possible concern match" : "Model-level campaign"}</span><b>{recall.verificationLabel}</b></div><strong>{recall.component}</strong><small>Campaign {recall.campaignNumber}{recall.manufacturer ? ` · ${recall.manufacturer}` : ""}</small>{recall.relevanceReasons.length ? <em>Matched intake topic: {recall.relevanceReasons.join(", ")}</em> : null}<p>{recall.summary}</p>{recall.consequence ? <details><summary>Consequence &amp; remedy</summary><p>{recall.consequence}</p>{recall.remedy ? <p>{recall.remedy}</p> : null}</details> : null}{recall.parkIt || recall.parkOutside ? <mark>{recall.parkIt ? "Park-it guidance reported" : "Park-outside guidance reported"} · confirm current VIN status and instructions</mark> : null}</article>) : <div className="sic-safety-empty">{safetyIntelligence.coverage?.recallCampaigns == null ? "Recall lookup unavailable or incomplete. Verify VIN at source." : "No model-level campaigns returned. Verify VIN at source."}</div>}</div>
                <div className="sic-safety-supporting"><NhtsaPublicCatalogPanel vehicleId={form.vehicleId} key={`${safetyIntelligence.model.year}-${safetyIntelligence.model.make}-${safetyIntelligence.model.model}-${safetyIntelligence.retrievedAt}`} intelligence={safetyIntelligence} /><NhtsaComplaintPatterns intelligence={safetyIntelligence} /></div>
              </div>
            </> : <div className={safetyIntelligenceError ? "sic-safety-status error" : "sic-safety-status"}>{safetyIntelligenceLoading ? "Retrieving model-level campaigns and complaint background from NHTSA…" : safetyIntelligenceError || "Safety intelligence will appear after vehicle specifications are available."}</div>}
          </section> : null}
        </section>

        {isDealershipInventory ? <section className={`sic-card sic-live-readiness ${selectedInventoryUnit ? "ready" : "unavailable"}`}><header><span><ClipboardCheck /></span><div><h2>Internal recon readiness</h2><p>Dealership inventory uses the governed inventory unit instead of a customer and appointment readiness snapshot.</p></div></header><div className="sic-readiness-unavailable inventory"><CarFront /><div><strong>{selectedInventoryUnit ? `${selectedInventoryUnit.inventoryNumber} is linked for internal work` : "Inventory unit required for internal recon"}</strong><span>{selectedInventoryUnit ? "Capture the inventory concern, keys, condition, owner, and target to open recon." : "An active inventory unit is required before internal recon can begin."}</span></div></div></section> : <section className={`sic-card sic-live-readiness ${readiness?.status.toLocaleLowerCase().replaceAll("_", "-") ?? "loading"}`}>
          <header><span><CalendarClock /></span><div><h2>Live service readiness</h2><p>Appointment match, current shop load, staff, bay capacity, resource reservations, and promise risk.</p></div><button disabled={readinessLoading || !form.customerId || !form.vehicleId} onClick={() => void evaluateReadiness()} type="button">{readinessLoading ? "Checking…" : "Refresh live facts"}</button></header>
          {readiness ? <><div className="sic-capacity-grid">
            <article className="appointment"><small>Matched appointment</small><strong>{readiness.appointment?.startsAt ? new Date(readiness.appointment.startsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Walk-in"}</strong><span>{readiness.appointment?.appointmentNumber ?? "Current capacity"}</span></article>
            <article><small>Arrival status</small><b className="status">{readiness.appointment?.timing ?? "ARRIVED"}</b><span>{new Date(form.arrivedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span></article>
            <article><small>Staff</small><strong>{readiness.facts.availableStaffCapacity} / {readiness.facts.activeStaffCapacity}</strong><i><em style={{ width: `${Math.min(100, readiness.facts.availableStaffCapacity / Math.max(1, readiness.facts.activeStaffCapacity) * 100)}%` }} /></i></article>
            <article><small>Bays</small><strong>{readiness.facts.availableBayCapacity} / {readiness.facts.activeBayCapacity}</strong><i><em style={{ width: `${Math.min(100, readiness.facts.availableBayCapacity / Math.max(1, readiness.facts.activeBayCapacity) * 100)}%` }} /></i></article>
            <article><small>Shop load</small><strong>{readiness.facts.openRepairOrders}</strong><span>{readiness.facts.overdueRepairOrders} overdue</span></article>
            <article><small>Promise confidence</small><strong>{readiness.promiseConfidence.replaceAll("_", " ")}</strong><span>{readiness.diagnosisOutlook.replaceAll("_", " ")}</span></article>
            <article className="decision"><small>Intake decision</small><b>{readiness.status === "READY" ? "Accept" : readiness.status === "ACCEPT_WITH_CONSTRAINTS" ? "Accept with constraints" : "Manager review"}</b><span>{readiness.recommendation}</span></article>
          </div><footer><span>Custody: Accept</span><span>Diagnosis: {readiness.diagnosisOutlook.replaceAll("_", " ").toLocaleLowerCase()}</span><span>Promise: {readiness.promiseConfidence.replaceAll("_", " ").toLocaleLowerCase()}</span><span>Live snapshot {new Date(readiness.generatedAt).toLocaleTimeString()}</span></footer></> : <div className={readinessError ? "sic-readiness-unavailable error" : "sic-readiness-unavailable"}><CalendarClock /><div><strong>{readinessError ? "Readiness unavailable" : "Select a customer and vehicle"}</strong><span>{readinessError || "Live appointment and capacity facts will appear here."}</span></div></div>}
        </section>}

        <section className="sic-card sic-concern">
          {sourceHandoff ? <p><strong>Service handoff from {sourceHandoff.title}.</strong> Verify the customer and vehicle before completing check-in.</p> : null}
          {sourceHandoff && !handoffAppointmentId && Boolean(readiness?.appointmentChoices?.length) ? <label className="field">
            <span>Which appointment is this visit?</span>
            <select value="" onChange={event => setHandoffAppointmentId(event.target.value)}>
              <option value="">Choose the correct appointment</option>
              <option value="walk-in">This is a separate walk-in visit</option>
              {readiness?.appointmentChoices?.map(appointment => <option key={appointment.id} value={appointment.id}>
                {appointment.appointmentNumber} · {appointment.title}{appointment.startsAt ? ` · ${new Date(appointment.startsAt).toLocaleString()}` : ""}
              </option>)}
            </select>
          </label> : null}
          {sourceHandoff && readiness?.appointment?.id === handoffAppointmentId && readiness.appointment.attendanceStatus !== "CHECKED_IN"
            ? <Link href={`/appointments?view=board&appointment=${encodeURIComponent(readiness.appointment.appointmentNumber)}`}>Open confirmed appointment to check in</Link> : null}
          {sourceHandoff && handoffAppointmentId ? <button type="button" onClick={() => setHandoffAppointmentId("")}>Change visit selection</button> : null}
          <header><span>3</span><div><h2>{isDealershipInventory ? "Inventory concern & recon request" : "Customer concern"}</h2><p>{isDealershipInventory ? "Record why the dealership vehicle entered recon and what inspection or condition requires attention." : "Record what the customer reports in their own words. This becomes the technician's starting context."}</p></div><em>{form.concernSummary.length} / 2,000</em></header>
          <label className="sic-concern-field"><span>{isDealershipInventory ? "What does inventory need inspected or repaired?" : "What is the customer experiencing?"} <b>Required</b></span><textarea maxLength={2000} onChange={(event) => update("concernSummary", event.target.value)} placeholder={isDealershipInventory ? "Example: Newly acquired inventory requires a complete safety inspection, front brake evaluation, warning-light diagnosis, and recon estimate." : "Example: Grinding noise from the front passenger side when braking."} ref={concernRef} rows={customerCheckIn ? 3 : 5} value={form.concernSummary} /><small><MessageSquareText />Use a separate line for each reported issue.</small></label>
          {(earlyReconPath || plannedOutsideVendor) && retryVendorOrderId ? <p role="status">The repair order is already open. This step records only the vendor plan or handoff. <Link href={repairReviewHref(retryVendorOrderId, undefined, { workflow: "shop", returnTo })}>Review existing repair order</Link></p>
          : !earlyReconPath && sourceHandoff && openVehicleOrders.length ? <section className="sic-ro-match" ref={repairOrderDecisionRef} aria-label="Link an existing repair order">
            <h3>Review open repair orders for this vehicle</h3>
            <p>Link only an order that covers this visit and its reported concerns. Leave the handoff pending if the existing work is unrelated.</p>
            {openVehicleOrders.map(order => <article key={order.id}>
              <strong>{order.repairOrderNumber}</strong><p>{order.serviceVisit.concernSummary}</p>
              <Link href={`/vehicles/repair-workbench?repairOrderId=${encodeURIComponent(order.id)}`}>Review order</Link>{" "}
              <button disabled={busy || !form.customerId} onClick={() => void linkHandoffOrder(order.id)} type="button">Link this repair order</button>
            </article>)}
          </section> : !earlyReconPath && selectedVehicle && selectedVehicleOrders.length ? <section className={`sic-ro-match ${sameConcernOrder ? "same-concern" : "vehicle-history"}`} ref={repairOrderDecisionRef}>
            <header><CarFront /><div><small>VIN / canonical vehicle match</small><strong>{selectedVehicle.vin ?? selectedVehicle.vehicleNumber} already exists</strong><span>This is the same canonical vehicle. The system will not create a second vehicle record.</span></div><b>{openVehicleOrders.length} open RO{openVehicleOrders.length === 1 ? "" : "s"} found</b></header>
            {sameConcernOrder ? <div className="sic-ro-decision"><div><small>Same open concern detected</small><strong>{sameConcernOrder.repairOrderNumber} · {sameConcernOrder.stage.replaceAll("_", " ")}</strong><span>{sameConcernOrder.serviceVisit.concernSummary}</span></div><nav><button disabled={busy || usesOutsideVendor && !form.vendorId || customerCheckIn && !form.customerId} onClick={() => void openExistingRepairOrder(sameConcernOrder.id)} type="button">{usesOutsideVendor ? "Route to vendor & open RO" : existingOrderAction}</button><em>Duplicate RO blocked</em></nav></div> : openVehicleOrders.length ? <><div className="sic-ro-list">{openVehicleOrders.map((order) => <article key={order.id}><div><strong>{order.repairOrderNumber}</strong><span>{order.serviceVisit.concernSummary}</span></div><nav><button disabled={busy || usesOutsideVendor && !form.vendorId || customerCheckIn && (!form.customerId || !eligibleOpenOrders.some(candidate => candidate.id === order.id))} onClick={() => void openExistingRepairOrder(order.id)} type="button">{usesOutsideVendor ? "Route to vendor & open" : existingOrderAction}</button>{openVehicleOrders.length > 1 ? <button className="danger" disabled={busy} onClick={() => void closeDuplicateRepairOrder(order)} type="button">Close duplicate</button> : null}</nav></article>)}</div>{openVehicleOrders.length > 1 ? <p className="sic-duplicate-help"><AlertTriangle />If one of these ROs was opened by mistake, close the unwanted duplicate and continue with the correct RO.</p> : null}{customerCheckIn ? <p>{conflictingOpenOrder ? "This vehicle has an active RO under a different customer or location. Review the existing record before adding work." : "Review the open order before recording additional work. This intake keeps one open repair order per vehicle."}</p> : <div className="sic-ro-new-choice"><div><strong>The concern appears different</strong><span>Review the open work above. Create another RO only when this is a separate problem or visit.</span></div><button className={newRepairOrderConfirmed ? "confirmed" : ""} onClick={() => setNewRepairOrderConfirmed(true)} type="button">{newRepairOrderConfirmed ? <><Check /> Separate RO confirmed</> : <><Plus /> Create separate RO for this concern</>}</button></div>}</> : <div className="sic-ro-decision"><div><small>Service history found</small><strong>No open repair order</strong><span>A new RO may be created for this visit while preserving the same canonical VIN record.</span></div><em>New visit allowed</em></div>}
          </section> : null}
          <details className="sic-more-context"><summary>Helpful prompts</summary><div className="sic-prompts"><span><Sparkles />Describe the symptom</span>{["Customer states…", "Occurs when…", "Started approximately…", "Warning light/message…", "Previous repair related to…"].map((prompt) => <button key={prompt} onClick={() => addPrompt(prompt)} type="button">+ {prompt}</button>)}</div></details>
          <details className="sic-more-context"><summary>Additional concern context &amp; advisor notes</summary><div className="sic-three-column"><label><span>When did it start?</span><input onChange={(event) => update("onset", event.target.value)} placeholder="Today, last week, after repair…" value={form.onset} /></label><label><span>Frequency / conditions</span><input onChange={(event) => update("frequency", event.target.value)} placeholder="Constant, cold start, highway…" value={form.frequency} /></label><label><span>Warning indicators</span><input onChange={(event) => update("warningIndicators", event.target.value)} placeholder="ABS, check engine, message…" value={form.warningIndicators} /></label></div><label className="sic-notes"><span>Advisor-only intake notes</span><textarea maxLength={2000} onChange={(event) => update("intakeNotes", event.target.value)} placeholder="Observations, prior conversations, access instructions, or context not stated by the customer." rows={3} value={form.intakeNotes} /></label></details>
        </section>

        <section className="sic-card sic-technician-assignment" id="technician-assignment">
          <header><div><h2>Work destination</h2></div></header>
          {earlyReconPath ? <p>{usesOutsideVendor ? "Outside vendor" : "Internal shop"}</p> : <div aria-label="Repair execution path" className="sic-execution-path" role="group"><button aria-pressed={!usesOutsideVendor} className={!usesOutsideVendor ? "active" : ""} onClick={() => setForm((value) => ({ ...value, executionPath: "INTERNAL_SHOP" }))} type="button"><UserRound /><span><strong>Internal shop</strong></span></button>{!sourceHandoff ? <button aria-pressed={usesOutsideVendor} className={usesOutsideVendor ? "active vendor" : ""} onClick={() => setForm((value) => ({ ...value, executionPath: "OUTSIDE_VENDOR", ownerUserId: currentUserId && options.users.some((user) => user.id === currentUserId) ? currentUserId : value.ownerUserId, vendorDirectFromSource: !earlyReconPath, vendorSentFrom: earlyReconPath ? "Dealership" : "Auction" }))} type="button"><Building2 /><span><strong>Outside vendor</strong></span></button> : <span>Use the repair order to assign outside work after check-in.</span>}</div>}
          {usesOutsideVendor ? <div className="sic-vendor-assignment"><label><span>Outside vendor</span><select aria-label="Assign outside vendor" onChange={(event) => update("vendorId", event.target.value)} value={form.vendorId}><option value="">Select outside vendor</option>{repairVendorRecords.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name} — {vendor.vendorType.replaceAll("_", " ").toLocaleLowerCase()}</option>)}</select></label><label><span>Accountable advisor</span><select aria-label="Accountable advisor" onChange={(event) => update("ownerUserId", event.target.value)} value={form.ownerUserId}>{otherActiveStaff.map((user) => <option key={user.id} value={user.id}>{staffAssignmentLabel(user)}</option>)}</select></label><label className="sic-vendor-direct"><input checked={form.vendorDirectFromSource} onChange={(event) => setForm((value) => ({ ...value, vendorDirectFromSource: event.target.checked, vendorSentFrom: event.target.checked ? "Auction" : "Dealership" }))} type="checkbox" /><span><strong>Direct from auction/source</strong><small>Do not create false dealership custody.</small></span></label><label><span>Sent from</span><input onChange={(event) => update("vendorSentFrom", event.target.value)} value={form.vendorSentFrom} /></label><label className="wide"><span>Requested outside work</span><p>{form.concernSummary.trim() || "Enter the concern above; it will be carried here."}</p><details><summary>Optional vendor-specific scope</summary><textarea aria-label="Vendor-specific scope" onChange={(event) => update("vendorScope", event.target.value)} placeholder="Add or refine the vendor-specific scope only if needed" rows={3} value={form.vendorScope} /></details></label><label><span>Expected return</span><input onChange={(event) => update("vendorExpectedReturnAt", event.target.value)} type="datetime-local" value={form.vendorExpectedReturnAt} /></label>{repairVendorRecords.length ? <div className="sic-vendor-selected"><Building2 /><span><strong>{selectedVendor?.name ?? "Select a vendor"}</strong><small>{selectedVendor ? `${selectedVendor.defaultLeadDays} day typical lead · advisor remains accountable` : "Choose the work destination above"}</small></span></div> : <div className="sic-vendor-selected empty"><Building2 /><span><strong>No saved outside vendors</strong><small>Add Diego Auto Body once, then return to select it.</small></span><Link href="/vehicles/outside-vendors">Add outside vendor</Link></div>}</div> : <div className="sic-technician-assignment-row"><label><span>Accountable staff at intake</span><select aria-label="Assign technician" onChange={(event) => update("ownerUserId", event.target.value)} value={form.ownerUserId}>{repairCapableTechnicians.length ? <optgroup label="Repair-capable staff">{repairCapableTechnicians.map((user) => <option key={user.id} value={user.id}>{staffAssignmentLabel(user)}</option>)}</optgroup> : null}{otherActiveStaff.length ? <optgroup label="Other active staff">{otherActiveStaff.map((user) => <option key={user.id} value={user.id}>{staffAssignmentLabel(user)}</option>)}</optgroup> : null}</select></label></div>}
          {usesOutsideVendor ? <div className="sic-vendor-quick-add"><button onClick={() => setVendorCreateOpen((open) => !open)} type="button"><Plus />{vendorCreateOpen ? "Cancel new vendor" : "Add new vendor"}</button>{vendorCreateOpen ? <div><label><span>Vendor name</span><input autoFocus onChange={(event) => setNewRepairVendor((vendor) => ({ ...vendor, name: event.target.value }))} placeholder="Diego Auto Body" value={newRepairVendor.name} /></label><label><span>Work type</span><select onChange={(event) => setNewRepairVendor((vendor) => ({ ...vendor, vendorType: event.target.value }))} value={newRepairVendor.vendorType}><option value="BODY_SHOP">Body shop</option><option value="MECHANICAL_SUBLET">Mechanical sublet</option><option value="GLASS">Glass</option><option value="CALIBRATION">Calibration</option><option value="DETAIL">Detail</option><option value="TRANSPORT">Transport</option><option value="OTHER">Other</option></select></label><label><span>Normal lead time</span><input min={0} onChange={(event) => setNewRepairVendor((vendor) => ({ ...vendor, defaultLeadDays: Number(event.target.value) }))} type="number" value={newRepairVendor.defaultLeadDays} /></label><button disabled={vendorBusy || newRepairVendor.name.trim().length < 2} onClick={() => void createRepairVendor()} type="button">{vendorBusy ? "Saving…" : "Save & select vendor"}</button></div> : null}</div> : null}
          <footer><ShieldCheck /><span>{usesOutsideVendor ? "The vendor is the work destination; the selected advisor remains the dealership's accountable owner. Approval and return QC remain required." : "Repair jobs are assigned after approval and readiness checks."}</span></footer>
        </section>

        <section className="sic-card sic-custody-card">
          <header><div><h2>{isDealershipInventory ? "Repair arrival & custody" : "Visit & Custody"}</h2><p>{isDealershipInventory ? "Establish arrival, keys, location, and accountable internal custody." : "Establish arrival, keys, and customer transportation."}</p></div></header>
          {initialAppointmentId && <label><input checked={appointmentArrivalConfirmed} onChange={event => setAppointmentArrivalConfirmed(event.target.checked)} type="checkbox" /> Confirm the vehicle has actually arrived for this appointment.</label>}
          {earlyReconPath && !plannedOutsideVendor && <label><input checked={earlyArrivalConfirmed} onChange={event => setEarlyArrivalConfirmed(event.target.checked)} required={!usesOutsideVendor} type="checkbox" /> {usesOutsideVendor ? "The vehicle has arrived at the selected outside vendor." : "The vehicle has arrived at the shop."}</label>}
          {plannedOutsideVendor ? <p role="status">Planning only. Record actual vendor receipt after delivery; no arrival or custody is recorded now.</p> : null}
          <div className="sic-custody-row">
            {!plannedOutsideVendor && <><label><span><Clock3 />{earlyReconPath && usesOutsideVendor ? "Vendor arrival" : "Arrival"}</span><input onChange={(event) => update("arrivedAt", event.target.value)} required type="datetime-local" value={form.arrivedAt} /></label>
            <label><span><KeyRound />Keys received</span><input max={20} min={0} onChange={(event) => update("keysReceivedCount", Number(event.target.value))} type="number" value={form.keysReceivedCount} /></label>
            <label><span>Key tag</span><input onChange={(event) => update("keyTag", event.target.value)} placeholder="Tag reference" value={form.keyTag} /></label></>}
            <label><span>Transportation</span><select onChange={(event) => update("transportMode", event.target.value)} value={form.transportMode}>{isDealershipInventory ? <option value="INTERNAL_TRANSPORT">Internal transport</option> : <><option value="CUSTOMER_WAITING">Customer waiting</option><option value="DROP_OFF">Customer drive / drop-off</option><option value="LOANER">Loaner</option><option value="SHUTTLE">Shuttle</option></>}<option value="TOW">Tow</option><option value="OTHER">Other</option></select></label>
          </div>
          <details className="sic-more-context"><summary>Authorization, ownership, promise &amp; advanced custody</summary><div className="sic-three-column"><label><span><CalendarClock />Intake target</span><input onChange={(event) => update("targetAt", event.target.value)} required type="datetime-local" value={form.targetAt} /></label><label><span>Customer promise</span><input onChange={(event) => update("promisedAt", event.target.value)} type="datetime-local" value={form.promisedAt} /></label>{isDealershipInventory && selectedInventoryUnit ? <label><span>Inventory location</span><input readOnly value={selectedLocation?.name ?? "Location on the linked inventory unit"} /></label> : <label><span>Location</span><select onChange={(event) => update("locationId", event.target.value)} value={form.locationId}>{options.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}<label><span>Priority</span><select onChange={(event) => update("urgency", event.target.value)} value={form.urgency}><option value="STANDARD">Standard</option><option value="WAITING_CUSTOMER">Customer waiting</option><option value="SAFETY_CONCERN">Potential safety concern</option><option value="COMEBACK_REVIEW">Possible comeback</option></select></label></div><div className="sic-two-column sic-consent">
            <label><span>Consent status</span><select onChange={(event) => update("consentStatus", event.target.value as IntakeState["consentStatus"])} value={form.consentStatus}><option value="PENDING">Pending</option><option value="DOCUMENTED">Documented</option><option value="NOT_REQUIRED">Not required</option></select></label>
            {form.consentStatus === "DOCUMENTED" ? <><label><span>Consent reference</span><input onChange={(event) => update("consentReference", event.target.value)} placeholder="Signature, call, or document reference" value={form.consentReference} /></label><label><span>Consent recorded at</span><input onChange={(event) => update("consentedAt", event.target.value)} type="datetime-local" value={form.consentedAt} /></label></> : null}
            <label><span>Promise notes</span><input onChange={(event) => update("promiseNotes", event.target.value)} placeholder="What did we commit to communicate or complete?" value={form.promiseNotes} /></label>
          </div></details>
        </section>
      </main>

      <aside className="sic-sidebar">
        <section className="sic-intake-summary"><h2>Live Intake Summary</h2>{isDealershipInventory ? <article><CarFront /><div><small>Relationship</small><strong>Dealership inventory</strong><span>Customer not required</span></div></article> : <article><UserRound /><div><small>Customer</small><strong>{selectedCustomer?.displayName ?? "Select customer"}</strong><span>{selectedCustomer?.phoneNumber ?? selectedCustomer?.email ?? "Canonical customer required"}</span></div></article>}<article><CarFront /><div><small>Vehicle</small><strong>{selectedVehicle ? vehicleLabel(selectedVehicle) : "Select vehicle"}</strong><span>{selectedVehicle?.vin ?? selectedVehicle?.licensePlate ?? "Canonical vehicle required"}</span>{selectedVehicle && <span>{selectedVehicle.color ?? "Color not recorded"}{selectedVehicle.stockNumber ? ` · Stock ${selectedVehicle.stockNumber}` : ""}</span>}</div></article>{isDealershipInventory ? <article><ClipboardCheck /><div><small>Inventory unit</small><strong>{selectedInventoryUnit?.inventoryNumber ?? "Inventory unit required"}</strong><span>{selectedInventoryUnit ? "Internal repairs linked" : "Required before internal recon"}</span></div></article> : <article><CalendarClock /><div><small>Appointment</small><strong>{readiness?.appointment?.appointmentNumber ?? "No appointment matched"}</strong><span>{readiness?.appointment?.startsAt ? new Date(readiness.appointment.startsAt).toLocaleString() : "Walk-in readiness applies"}</span></div></article>}<div className="sic-summary-progress"><span>Readiness overview</span><b>{checklist.filter((item) => item.ready).length}/{checklist.length} complete</b><i><em style={{ width: `${checklist.filter((item) => item.ready).length / checklist.length * 100}%` }} /></i></div><dl><div><dt>Custody status</dt><dd>{plannedOutsideVendor ? "Not yet received" : form.keysReceivedCount > 0 ? "Accept" : "Review"}</dd></div><div><dt>{usesOutsideVendor ? "Accountable advisor" : "Intake owner"}</dt><dd>{selectedOwner?.name ?? "Required"}</dd></div>{usesOutsideVendor ? <div><dt>Work destination</dt><dd>{selectedVendor?.name ?? "Required"}</dd></div> : null}<div><dt>Location</dt><dd>{selectedLocation?.name ?? "Required"}</dd></div><div><dt>Target update</dt><dd>{form.targetAt ? new Date(form.targetAt).toLocaleString() : "Required"}</dd></div></dl><div className="sic-readiness"><h2>Check-in requirements</h2>{checklist.map((item) => <p className={item.ready ? "ready" : ""} key={item.label}><i>{item.ready ? <Check /> : null}</i><span>{item.label}</span></p>)}<strong>{checklist.filter((item) => item.ready).length} / {checklist.length}</strong></div></section>
      </aside>
    </div>

    {drawer ? <div className="sic-drawer-backdrop" role="presentation"><section aria-label="Add new customer" aria-modal="true" className="sic-create-drawer" role="dialog">
      <header><div><small>Find Arrival</small><h2>Add New Customer</h2><p>The server checks canonical records and duplicate signals before this record is selected.</p></div><button aria-label="Close" onClick={() => { setCustomerDrawerMessage(""); setDrawer(null); }} type="button"><X /></button></header>
      <div className="sic-drawer-fields">
        <p className={customerDrawerMessage && customerDrawerMessage !== "Saving customer..." ? "sic-drawer-message error" : "sic-drawer-message"} role="status">{customerDrawerMessage || "Enter a name plus a phone number or email, then create and select the customer."}</p>
        <label><span>Customer name <b>Required</b></span><input autoFocus onChange={(event) => { setCustomerDrawerMessage(""); setNewCustomer((value) => ({ ...value, displayName: event.target.value })); }} value={newCustomer.displayName} /></label>
        <label><span>Mobile phone <b>Phone or email required</b></span><input onChange={(event) => { setCustomerDrawerMessage(""); setNewCustomer((value) => ({ ...value, phoneNumber: event.target.value })); }} placeholder="612 342 5656" type="tel" value={newCustomer.phoneNumber} /></label>
        <label><span>Email</span><input onChange={(event) => { setCustomerDrawerMessage(""); setNewCustomer((value) => ({ ...value, email: event.target.value })); }} type="email" value={newCustomer.email} /></label>
        <label><span>Preferred contact</span><select onChange={(event) => { setCustomerDrawerMessage(""); setNewCustomer((value) => ({ ...value, preferredContactMethod: event.target.value })); }} value={newCustomer.preferredContactMethod}><option value="PHONE">Phone</option><option value="SMS">Text message</option><option value="EMAIL">Email</option></select></label>
        <label className="wide"><span>Address</span><input onChange={(event) => { setCustomerDrawerMessage(""); setNewCustomer((value) => ({ ...value, address: event.target.value })); }} value={newCustomer.address} /></label>
      </div>
      <footer><button onClick={() => { setCustomerDrawerMessage(""); setDrawer(null); }} type="button">Cancel</button><button className="primary" disabled={busy || !customerDraftReady} onClick={() => void createCustomer()} type="button">{busy ? "Saving…" : "Create & Select Customer"}</button></footer>
    </section></div> : null}

    <footer className={`sic-footer ${checkInError || draftFeedback ? compact.intakeFooterWithError : ""}`}>{draftFeedback && <p role={draftFeedback.error ? "alert" : "status"} className={draftFeedback.error ? compact.intakeFooterError : compact.intakeDraftFeedback}>{draftFeedback.message}</p>}{checkInError && <p className={compact.intakeFooterError} role="alert">{checkInError}</p>}<div><Link href={returnTo ?? "/vehicles/shop-recon"}>Cancel</Link><span><ShieldCheck />No repair authorization or estimate approval is implied by check-in.</span>{!customerCheckIn && <span>Next: {nextActionLabel}</span>}</div>{serviceIntakeDraftKey && <button className={compact.intakeSaveDraft} disabled={busy} onClick={saveDraft} type="button">Save draft</button>}<button disabled={busy || (!ready && readinessLoading)} onClick={runFooterAction} type="button">{busy ? sameConcernOrder ? "Opening existing repair order…" : "Creating repair order…" : nextActionLabel}<ChevronRight /></button></footer>
  </form>;
}
