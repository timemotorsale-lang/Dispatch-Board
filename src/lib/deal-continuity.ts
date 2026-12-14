import { normalizeLoanerCondition } from "./loaner-return-inspection";

export type DealCustomerChoice = {
  id: string; name: string; customerNumber: string; phone: string; email: string;
  dealPrefill?: { address?: string; dateOfBirth?: string; idLast4?: string; idState?: string; idType?: string; ssnLast4?: string };
};

export type DealCustomerList = {
  items: DealCustomerChoice[];
  nextCursor: string | null;
  error?: string;
};

export function dealCustomerDisplayNumber(customer: { id: string; customerNumber?: string | null }) {
  const value = customer.customerNumber?.trim() ?? "";
  const opaque = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value) || /^c[a-z\d]{24,}$/i.test(value);
  return value && value !== customer.id && !opaque ? value : "";
}
export type DealVehicleChoice = {
  trim?: string; recordedMileage?: string; mileageRecordedAt?: string;
  interiorColor?: string; bodyStyle?: string; engine?: string; transmission?: string; drivetrain?: string; fuelType?: string;
  id: string; label: string; vin: string; stockNumber: string; inventoryUnitId: string | null;
  year: string; make: string; model: string; color: string; licensePlate: string; locationId: string | null;
  availability: string; eligibleForUse: boolean;
};
export function inventoryVehicleDetails(vehicle: DealVehicleChoice) {
  return {
    vin: vehicle.vin, stockNumber: vehicle.stockNumber, year: vehicle.year, make: vehicle.make, model: vehicle.model,
    trim: vehicle.trim, color: vehicle.color, interiorColor: vehicle.interiorColor, bodyStyle: vehicle.bodyStyle,
    engine: vehicle.engine, transmission: vehicle.transmission, drivetrain: vehicle.drivetrain, fuelType: vehicle.fuelType,
    recordedMileage: vehicle.recordedMileage, mileageRecordedAt: vehicle.mileageRecordedAt,
    licensePlate: vehicle.licensePlate
  };
}
export function prefillDealVehicle<Value extends Record<string, unknown>>(current: Value, vehicle: DealVehicleChoice): Value {
  const details = { ...inventoryVehicleDetails(vehicle), license: vehicle.licensePlate, bodyType: vehicle.bodyStyle, driveTrain: vehicle.drivetrain };
  const next = { ...current };
  let changed = false;
  for (const [key, value] of Object.entries(details)) {
    if (key in current && value && current[key] === "") {
      next[key as keyof Value] = value as Value[keyof Value];
      changed = true;
    }
  }
  return changed ? next : current;
}
export type DealIdentity = { customerId: string; vehicleId: string; inventoryUnitId: string | null; sourceDraftId?: string; sourceJacketId?: string; sourceVehicleId?: string; vehicle?: DealVehicleChoice | null };
export const emptyDealIdentity: DealIdentity = { customerId: "", vehicleId: "", inventoryUnitId: null, sourceDraftId: "", sourceJacketId: "", sourceVehicleId: "", vehicle: null };
export function vehicleUseOverlaps(existing: { status: string; startsAt: Date; expectedReturnAt: Date }, startsAt: Date, endsAt: Date) {
  return ["CHECKED_OUT", "RETURNED_REVIEW"].includes(existing.status) || (existing.status === "RESERVED" && existing.startsAt < endsAt && existing.expectedReturnAt > startsAt);
}
export function normalizeVehicleUseCommand(raw: Record<string, unknown>) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Enter a valid vehicle-use request.");
  const activate = raw.action === "ACTIVATE";
  const action = activate ? "HANDOFF" : String(raw.action ?? "");
  if (!["RESERVE", "HANDOFF", "RETURN", "EXTEND", "CANCEL", "COMPLETE", "INSPECT_RETURN"].includes(action)) throw new Error("Choose a supported vehicle-use action.");
  const operationKey = String(raw.operationKey ?? "").trim();
  if (!/^[a-zA-Z0-9-]{8,100}$/.test(operationKey)) throw new Error("A stable request reference is required.");
  const historicalHandoff = action === "HANDOFF" && raw.historicalHandoff === true;
  const routineHandoff = action === "HANDOFF" && !historicalHandoff;
  const reason = String(raw.reason ?? "").trim() || (routineHandoff ? "Recorded actual vehicle checkout" : "");
  if (!reason || reason.length > 500) throw new Error("Enter a brief reason, up to 500 characters.");
  const parse = (value: unknown, label: string) => { const source = String(value ?? ""); const result = new Date(source); if (!/T.*(Z|[+-]\d{2}:\d{2})$/.test(source) || Number.isNaN(result.getTime())) throw new Error(`Enter a valid ${label} with a timezone offset.`); return result; };
  const startsAt = activate ? parse(raw.occurredAt, "actual checkout time") : action === "RESERVE" ? parse(raw.startsAt, "pickup time") : null;
  const expectedReturnAt = activate || ["RESERVE", "EXTEND"].includes(action) || action === "HANDOFF" && Boolean(raw.expectedReturnAt) ? parse(raw.expectedReturnAt, "expected return time") : null;
  if (startsAt && expectedReturnAt && expectedReturnAt <= startsAt) throw new Error("Expected return must follow pickup.");
  const occurredAt = ["HANDOFF", "RETURN"].includes(action) ? parse(raw.occurredAt, "handoff / return time") : null;
  if (occurredAt && occurredAt.getTime() > Date.now() + 60000) throw new Error("Actual handoff / return cannot be in the future.");
  const evidence = Array.isArray(raw.evidence) ? raw.evidence.filter((value): value is string => typeof value === "string").map(value => value.trim()).filter(Boolean).slice(0, 20) : [];
  const odometer = raw.odometer === "" || raw.odometer == null ? null : Number(raw.odometer);
  if (occurredAt && (odometer == null || !Number.isSafeInteger(odometer) || odometer < 0)) throw new Error("Enter the actual odometer reading.");
  if (occurredAt && (!String(raw.condition ?? "").trim() || !String(raw.fuel ?? "").trim() || !String(raw.recipient ?? "").trim())) throw new Error("Enter the fuel level, vehicle condition, and who received the vehicle.");
  if (occurredAt && raw.keysVerified !== true) throw new Error("Confirm that you verified the keys.");
  if (occurredAt && !routineHandoff && !evidence.length) throw new Error(historicalHandoff ? "Enter a dated handoff record, such as the signed pickup record or inspection report." : "Enter the return inspection or receiving record reference.");
  if (action === "HANDOFF" && raw.driverVerified !== true) throw new Error("Verify the current driver and applicable coverage before handoff.");
  const cancelDraft = action === "CANCEL" && !raw.bookingId;
  if (cancelDraft && raw.noHandoffConfirmed !== true) throw new Error("Confirm the vehicle was never handed over before cancelling this draft.");
  if (!activate && !cancelDraft && action !== "RESERVE" && (!String(raw.bookingId ?? "").trim() || !Number.isSafeInteger(Number(raw.expectedVersion)) || Number(raw.expectedVersion) < 1)) throw new Error("Reload the assignment before recording this action.");
  if (activate && raw.bookingId) throw new Error("Use the existing reserved checkout instead of creating another rental.");
  const loanerInspection = action === "INSPECT_RETURN" || action === "COMPLETE" && raw.loanerInspection !== undefined
    ? normalizeLoanerCondition(raw.loanerInspection) : undefined;
  if (action === "INSPECT_RETURN" && !loanerInspection?.hasIssue) throw new Error("Use Complete Loaner for a satisfactory condition check.");
  if (action === "COMPLETE" && loanerInspection && (loanerInspection.hasIssue || raw.noChargeConfirmed !== true)) {
    throw new Error("Confirm all condition items are OK and no charges or deposits need settlement.");
  }
  const completion = action === "COMPLETE" ? {
    inspected: raw.inspected === true,
    settlementReference: String(raw.settlementReference ?? "").trim().slice(0, 500),
    settlementException: raw.settlementException === true
  } : null;
  return { activate, action, operationKey, reason, startsAt, expectedReturnAt, occurredAt, bookingId: String(raw.bookingId ?? ""), expectedVersion: activate ? 1 : action === "RESERVE" || cancelDraft ? 0 : Number(raw.expectedVersion), agreementJacketId: String(raw.agreementJacketId ?? ""), evidence, odometer, fuel: String(raw.fuel ?? "").trim().slice(0, 100), condition: String(raw.condition ?? "").trim().slice(0, 1000), recipient: String(raw.recipient ?? "").trim().slice(0, 200), keysVerified: raw.keysVerified === true, driverVerified: raw.driverVerified === true, ...(completion ? { completion } : {}), ...(loanerInspection ? { loanerInspection } : {}), ...(action === "COMPLETE" && raw.conditionIssueResolved === true ? { conditionIssueResolved: true } : {}), ...(historicalHandoff ? { historicalHandoff } : {}), ...(cancelDraft && Number.isInteger(raw.draftRevision) ? { draftRevision: Number(raw.draftRevision) } : {}) };
}
