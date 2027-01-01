import type { NhtsaDecodeResult } from "@/server/vehicle-identification/nhtsa";
export function specificationRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function interiorColorFromSnapshot(value: unknown) {
  const color = specificationRecord(specificationRecord(value).specifications).interiorColor;
  return typeof color === "string" ? color : null;
}
export function intakeSpecificationSnapshot(interiorColor: string | undefined, decode: NhtsaDecodeResult | null, identity: { vin: string | null; year: number | null; make: string | null; model: string | null }, now: Date) {
  const same = (a: string | null, b: string | null) => a?.trim().toUpperCase() === b?.trim().toUpperCase();
  const verified = decode && decode.vin === identity.vin && decode.decoded.modelYear === identity.year && same(decode.decoded.make, identity.make) && same(decode.decoded.model, identity.model) ? decode : null;
  if (!interiorColor && !verified) return null;
  const specifications = { ...verified?.decoded, ...(interiorColor ? { interiorColor } : {}) };
  const fieldOrigins = Object.fromEntries(Object.entries(specifications).filter(([, value]) => value != null && value !== "").map(([key]) => [key, key === "interiorColor" ? { authority: "STAFF_OBSERVATION", source: "STAFF_OBSERVED", confirmedAt: now.toISOString() } : { authority: "MANUFACTURER_SUBMITTED_VIN_DATA", source: "NHTSA_VPIC", sourceReference: identity.vin, retrievedAt: verified?.retrievedAt, mappingVersion: verified?.mappingVersion }]));
  return { vin: identity.vin, provider: verified?.provider ?? "STAFF_CONFIRMED", decodedAt: verified?.retrievedAt ?? null, mappingVersion: verified?.mappingVersion ?? 1, specifications, fieldOrigins, warnings: verified?.warnings ?? [] };
}
export function visibleSpecificationEntries(value: unknown) {
  return Object.entries(specificationRecord(value)).filter(([key, val]) => ["engineModel", "horsepower", "transmissionSpeeds", "electrificationLevel", "batteryKWh", "seats", "seatRows", "plantCity", "plantState", "abs", "electronicStabilityControl", "airbagsFront", "airbagsSide", "airbagsCurtain", "airbagsKnee", "airbagsSeatCushion", "seatBelts", "pretensioners", "brakeSystemType", "brakeSystemDescription", "tractionControl", "tirePressureMonitoring", "adaptiveCruiseControl", "blindSpotMonitoring", "blindSpotIntervention", "forwardCollisionWarning", "crashImminentBraking", "dynamicBrakeSupport", "pedestrianAutomaticEmergencyBraking", "laneDepartureWarning", "laneKeepSystem", "laneCenteringAssistance", "rearAutomaticEmergencyBraking", "rearCrossTrafficAlert", "rearVisibilitySystem", "parkAssist", "adaptiveHeadlights", "adaptiveDrivingBeam", "batteryType", "batteryVoltage", "batteryVoltageTo", "batteryKWhTo", "batteryModules", "batteryCells", "batteryPacks", "chargerLevel", "chargerPowerKW", "evDriveUnit", "engineManufacturer", "engineKW", "turbo", "curbWeightLB", "wheelBaseShortIN", "wheelBaseLongIN", "trackWidthIN", "wheelSizeFrontIN", "wheelSizeRearIN", "plantCompanyName", "bodyClass", "cabType", "displacementLiters", "doors", "driveType", "engineConfiguration", "engineCylinders", "fuelTypePrimary", "fuelTypeSecondary", "gvwr", "manufacturer", "plantCountry", "series", "transmissionStyle", "trim", "vehicleType"].includes(key) && (typeof val === "number" || typeof val === "string" && val.trim() !== "" && !/^(not applicable|not available|unknown)$/i.test(val.trim()))).map(([key, val]) => [key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, c => c.toUpperCase()), String(val)] as const);
}
export function recallStatusLabel(source: string | undefined, count: number | null | undefined) {
  if (source === "STALE") return "Prior campaigns · refresh";
  if (source !== "AVAILABLE" || count == null) return "Campaigns unavailable";
  return `${count} potential campaign${count === 1 ? "" : "s"}`;
}
