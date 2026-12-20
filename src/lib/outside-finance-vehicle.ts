import { prefillDealVehicle, type DealVehicleChoice } from "./deal-continuity";

export const EMPTY_OUTSIDE_VEHICLE = { vin: "", stockNumber: "", year: "", make: "", model: "", trim: "", color: "", licensePlate: "", mileage: "", odometerStatus: "Actual miles", lotLocation: "", canonicalVehicleId: "" };
export type OutsideVehicleFacts = typeof EMPTY_OUTSIDE_VEHICLE;
const LEGACY_LABELS = { vin: "VIN", stockNumber: "Stock no.", year: "Year", make: "Make", model: "Model", trim: "Trim", color: "Color", licensePlate: "Plate", mileage: "Mileage", odometerStatus: "Odometer status", lotLocation: "Lot / key location" } as const;
export const isOutsideVin = (value: string) => /^[A-HJ-NPR-Z0-9]{17}$/.test(value);
export function normalizeOutsideVin(value: string) { return value.toUpperCase().replace(/\s/g, ""); }

export function restoreOutsideVehicle(fields: unknown, reference: string): OutsideVehicleFacts {
  const source = fields && typeof fields === "object" ? fields as Record<string, unknown> : {};
  const result = { ...EMPTY_OUTSIDE_VEHICLE };
  for (const [key, label] of Object.entries(LEGACY_LABELS)) {
    const value = source[`outside-finance-one-pay:${label}:0`];
    if (typeof value === "string") result[key as keyof typeof LEGACY_LABELS] = value;
  }
  result.vin = normalizeOutsideVin(result.vin);
  if (!result.vin && isOutsideVin(normalizeOutsideVin(reference))) result.vin = normalizeOutsideVin(reference);
  // A historical free-text vehicle reference is not necessarily a stock number.
  if (!result.stockNumber && !isOutsideVin(normalizeOutsideVin(reference)) && /^[A-Za-z0-9-]+$/.test(reference.trim())) result.stockNumber = reference.trim();
  return result;
}

export function changeOutsideVehicleVin(current: OutsideVehicleFacts, value: string): OutsideVehicleFacts {
  const vin = normalizeOutsideVin(value);
  if (vin === current.vin) return current;
  // Changing a previously identified VIN must not carry its decoded or manual vehicle facts to another VIN.
  return isOutsideVin(current.vin) ? { ...EMPTY_OUTSIDE_VEHICLE, vin } : { ...current, vin };
}

export function reconcileOutsideCanonicalVehicle(current: OutsideVehicleFacts, vehicle: DealVehicleChoice): OutsideVehicleFacts {
  const changed = Boolean((current.canonicalVehicleId && current.canonicalVehicleId !== vehicle.id) || (current.vin && normalizeOutsideVin(current.vin) !== normalizeOutsideVin(vehicle.vin)));
  const base = changed ? { ...EMPTY_OUTSIDE_VEHICLE } : current;
  const next = prefillDealVehicle({ ...base, vin: vehicle.vin, stockNumber: vehicle.stockNumber, canonicalVehicleId: vehicle.id }, vehicle);
  // Inventory mileage is a recorded reading, not a newly verified delivery odometer; keep it separate.
  return Object.keys(next).every(key => next[key as keyof OutsideVehicleFacts] === current[key as keyof OutsideVehicleFacts]) ? current : next;
}
