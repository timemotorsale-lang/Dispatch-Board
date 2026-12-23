import { normalizeCanonicalVin } from "@/server/vehicle-registry/domain";

export type VehicleDecode = {
  engineModel?: string | null;
  horsepower?: string | null;
  transmissionSpeeds?: string | null;
  electrificationLevel?: string | null;
  batteryKWh?: string | null;
  seats?: string | null;
  seatRows?: string | null;
  plantCity?: string | null;
  plantState?: string | null;
  abs?: string | null;
  electronicStabilityControl?: string | null;
  airbagsFront?: string | null;
  airbagsSide?: string | null;
  airbagsCurtain?: string | null;
  airbagsKnee?: string | null;
  airbagsSeatCushion?: string | null;
  seatBelts?: string | null;
  pretensioners?: string | null;
  brakeSystemType?: string | null;
  brakeSystemDescription?: string | null;
  tractionControl?: string | null;
  tirePressureMonitoring?: string | null;
  adaptiveCruiseControl?: string | null;
  blindSpotMonitoring?: string | null;
  blindSpotIntervention?: string | null;
  forwardCollisionWarning?: string | null;
  crashImminentBraking?: string | null;
  dynamicBrakeSupport?: string | null;
  pedestrianAutomaticEmergencyBraking?: string | null;
  laneDepartureWarning?: string | null;
  laneKeepSystem?: string | null;
  laneCenteringAssistance?: string | null;
  rearAutomaticEmergencyBraking?: string | null;
  rearCrossTrafficAlert?: string | null;
  rearVisibilitySystem?: string | null;
  parkAssist?: string | null;
  adaptiveHeadlights?: string | null;
  adaptiveDrivingBeam?: string | null;
  batteryType?: string | null;
  batteryVoltage?: string | null;
  batteryVoltageTo?: string | null;
  batteryKWhTo?: string | null;
  batteryModules?: string | null;
  batteryCells?: string | null;
  batteryPacks?: string | null;
  chargerLevel?: string | null;
  chargerPowerKW?: string | null;
  evDriveUnit?: string | null;
  engineManufacturer?: string | null;
  engineKW?: string | null;
  turbo?: string | null;
  curbWeightLB?: string | null;
  wheelBaseShortIN?: string | null;
  wheelBaseLongIN?: string | null;
  trackWidthIN?: string | null;
  wheelSizeFrontIN?: string | null;
  wheelSizeRearIN?: string | null;
  plantCompanyName?: string | null;
  bodyClass: string | null;
  cabType: string | null;
  displacementLiters: string | null;
  doors: string | null;
  driveType: string | null;
  engineConfiguration: string | null;
  engineCylinders: string | null;
  fuelTypePrimary: string | null;
  fuelTypeSecondary: string | null;
  gvwr: string | null;
  make: string;
  manufacturer: string | null;
  model: string;
  modelYear: number;
  plantCountry: string | null;
  series: string | null;
  transmissionStyle: string | null;
  trim: string | null;
  vehicleType: string | null;
};

export type NhtsaDecodeResult = {
  decoded: VehicleDecode;
  mappingVersion: number;
  provider: "NHTSA_VPIC";
  retrievedAt: string;
  vin: string;
  warnings: string[];
};

type Fetcher = typeof fetch;
type NhtsaRow = Record<string, unknown>;
type NhtsaDecodeOptions = { fetcher?: Fetcher; now?: () => Date; modelYear?: number };

export type NhtsaBatchDecodeInput = { vin: unknown; modelYear?: number };
export type NhtsaBatchDecodeItem =
  | { vin: string; status: "DECODED"; result: NhtsaDecodeResult }
  | { vin: string | null; status: "ERROR"; error: string };

function value(row: NhtsaRow, key: string) {
  const candidate = row[key];
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
}

function message(error: unknown) { return error instanceof Error ? error.message : "NHTSA VIN decoding failed."; }

function validateYear(year: number | undefined, now: Date) {
  if (year !== undefined && (!Number.isInteger(year) || year < 1980 || year > now.getFullYear() + 2)) throw new Error("Model year must be a whole year from 1980 through the supported current range.");
}

async function requestRows(url: string, options: NhtsaDecodeOptions, init: RequestInit = {}): Promise<NhtsaRow[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7_000);
  try {
    const response = await (options.fetcher ?? fetch)(url, { ...init, cache: "no-store", headers: { accept: "application/json", ...init.headers }, signal: controller.signal });
    if (!response.ok) throw new Error(`NHTSA returned HTTP ${response.status}.`);
    const payload = await response.json() as { Results?: NhtsaRow[] };
    if (!Array.isArray(payload?.Results) || payload.Results.some(row => !row || typeof row !== "object" || Array.isArray(row))) throw new Error("NHTSA returned an invalid VIN response.");
    return payload.Results;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("NHTSA VIN decoding timed out. Confirm vehicle details manually or try again.");
    throw error;
  } finally { clearTimeout(timeout); }
}

// The documented flat vPIC response represents missing data as empty strings.
// Preserve null/unknown separately from an explicit manufacturer-reported value,
// including "Optional", "Standard" and "Not Available"; none proves actual fitment.
function decodeRow(row: NhtsaRow, vin: string, requestedYear: number | undefined, retrievedAt: Date): NhtsaDecodeResult {
  const errorCodes = (value(row, "ErrorCode") ?? "").split(",").map(code => code.trim());
  if (errorCodes.some(code => !["0", "14"].includes(code))) throw new Error(value(row, "ErrorText") ?? "NHTSA could not decode this VIN.");
  const make = value(row, "Make"); const model = value(row, "Model"); const modelYear = Number(value(row, "ModelYear"));
  if (!make || !model || !Number.isInteger(modelYear) || modelYear < 1980 || modelYear > retrievedAt.getFullYear() + 2) throw new Error("NHTSA could not determine the required year, make, and model for this VIN.");
  if (value(row, "VIN")?.toUpperCase() !== vin) throw new Error("NHTSA did not confirm the requested VIN. Verify the vehicle and retry.");
  if (requestedYear !== undefined && requestedYear !== modelYear) throw new Error("NHTSA returned a model year different from the requested year. Review the VIN and year before using this decode.");
  return {
    decoded: {
      engineModel: value(row, "EngineModel"), horsepower: value(row, "EngineHP"), transmissionSpeeds: value(row, "TransmissionSpeeds"), electrificationLevel: value(row, "ElectrificationLevel"), batteryKWh: value(row, "BatteryKWh"),
      seats: value(row, "Seats"), seatRows: value(row, "SeatRows"), plantCity: value(row, "PlantCity"), plantState: value(row, "PlantState"), abs: value(row, "ABS"), electronicStabilityControl: value(row, "ESC"),
      airbagsFront: value(row, "AirBagLocFront"), airbagsSide: value(row, "AirBagLocSide"), airbagsCurtain: value(row, "AirBagLocCurtain"),
      bodyClass: value(row, "BodyClass"), cabType: value(row, "BodyCabType") ?? value(row, "CabType"), displacementLiters: value(row, "DisplacementL"), doors: value(row, "Doors"), driveType: value(row, "DriveType"),
      engineConfiguration: value(row, "EngineConfiguration"), engineCylinders: value(row, "EngineCylinders"), fuelTypePrimary: value(row, "FuelTypePrimary"), fuelTypeSecondary: value(row, "FuelTypeSecondary"),
      gvwr: value(row, "GVWR") ?? value(row, "GrossVehicleWeightRatingFrom"), make, manufacturer: value(row, "Manufacturer"), model, modelYear, plantCountry: value(row, "PlantCountry"), series: value(row, "Series"),
      transmissionStyle: value(row, "TransmissionStyle"), trim: value(row, "Trim"), vehicleType: value(row, "VehicleType"),
      airbagsKnee: value(row, "AirBagLocKnee"), airbagsSeatCushion: value(row, "AirBagLocSeatCushion"), seatBelts: value(row, "SeatBeltsAll"), pretensioners: value(row, "Pretensioner"),
      brakeSystemType: value(row, "BrakeSystemType"), brakeSystemDescription: value(row, "BrakeSystemDesc"), tractionControl: value(row, "TractionControl"), tirePressureMonitoring: value(row, "TPMS"),
      adaptiveCruiseControl: value(row, "AdaptiveCruiseControl"), blindSpotMonitoring: value(row, "BlindSpotMon"), blindSpotIntervention: value(row, "BlindSpotIntervention"), forwardCollisionWarning: value(row, "ForwardCollisionWarning"),
      crashImminentBraking: value(row, "CIB"), dynamicBrakeSupport: value(row, "DynamicBrakeSupport"), pedestrianAutomaticEmergencyBraking: value(row, "PedestrianAutomaticEmergencyBraking"),
      laneDepartureWarning: value(row, "LaneDepartureWarning"), laneKeepSystem: value(row, "LaneKeepSystem"), laneCenteringAssistance: value(row, "LaneCenteringAssistance"),
      rearAutomaticEmergencyBraking: value(row, "RearAutomaticEmergencyBraking"), rearCrossTrafficAlert: value(row, "RearCrossTrafficAlert"), rearVisibilitySystem: value(row, "RearVisibilitySystem"), parkAssist: value(row, "ParkAssist"), adaptiveHeadlights: value(row, "AdaptiveHeadlights"), adaptiveDrivingBeam: value(row, "AdaptiveDrivingBeam"),
      batteryType: value(row, "BatteryType"), batteryVoltage: value(row, "BatteryV"), batteryVoltageTo: value(row, "BatteryV_to"), batteryKWhTo: value(row, "BatteryKWh_to"), batteryModules: value(row, "BatteryModules"), batteryCells: value(row, "BatteryCells"), batteryPacks: value(row, "BatteryPacks"),
      chargerLevel: value(row, "ChargerLevel"), chargerPowerKW: value(row, "ChargerPowerKW"), evDriveUnit: value(row, "EVDriveUnit"), engineManufacturer: value(row, "EngineManufacturer"), engineKW: value(row, "EngineKW"), turbo: value(row, "Turbo"),
      curbWeightLB: value(row, "CurbWeightLB"), wheelBaseShortIN: value(row, "WheelBaseShort"), wheelBaseLongIN: value(row, "WheelBaseLong"), trackWidthIN: value(row, "TrackWidth"), wheelSizeFrontIN: value(row, "WheelSizeFront"), wheelSizeRearIN: value(row, "WheelSizeRear"), plantCompanyName: value(row, "PlantCompanyName"),
    },
    mappingVersion: 3, provider: "NHTSA_VPIC", retrievedAt: retrievedAt.toISOString(), vin,
    warnings: [value(row, "AdditionalErrorText"), ...(errorCodes.includes("14") ? [value(row, "ErrorText") || "NHTSA returned an incomplete decode; verify the vehicle."] : [])].filter((warning): warning is string => Boolean(warning))
  };
}

export async function decodeVinWithNhtsa(vinValue: unknown, options: NhtsaDecodeOptions = {}): Promise<NhtsaDecodeResult> {
  const vin = normalizeCanonicalVin({ vin: vinValue }).normalized!;
  validateYear(options.modelYear, options.now?.() ?? new Date());
  const rows = await requestRows(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json${options.modelYear ? `&modelyear=${options.modelYear}` : ""}`, options);
  if (rows.length !== 1) throw new Error("NHTSA did not return exactly one decoded vehicle record.");
  return decodeRow(rows[0], vin, options.modelYear, options.now?.() ?? new Date());
}

/** One documented vPIC POST, a maximum of 50 inputs, and a result for every input.
 * Only identical VIN/year requests are deduplicated. Never correlate by row order.
 */
export async function decodeVinBatchWithNhtsa(entries: readonly NhtsaBatchDecodeInput[], options: Omit<NhtsaDecodeOptions, "modelYear"> = {}): Promise<NhtsaBatchDecodeItem[]> {
  if (!entries.length || entries.length > 50) throw new Error("NHTSA batch decode requires 1 to 50 VINs.");
  const now = options.now?.() ?? new Date();
  const inputRows = entries.map(entry => {
    let vin: string | null = null;
    try {
      vin = normalizeCanonicalVin({ vin: entry?.vin }).normalized!;
      validateYear(entry.modelYear, now);
      return { vin, modelYear: entry.modelYear, error: null };
    } catch (error) { return { vin, modelYear: undefined, error: message(error) }; }
  });
  const unique = new Map<string, number | undefined>();
  const conflicts = new Set<string>();
  for (const row of inputRows) {
    if (!row.vin || row.error) continue;
    if (unique.has(row.vin) && unique.get(row.vin) !== row.modelYear) conflicts.add(row.vin);
    else unique.set(row.vin, row.modelYear);
  }
  for (const vin of conflicts) unique.delete(vin);
  const decoded = new Map<string, NhtsaBatchDecodeItem>();
  let requestError: string | null = null;
  if (unique.size) {
    try {
      const data = [...unique].map(([vin, year]) => year === undefined ? vin : `${vin},${year}`).join(";");
      const rows = await requestRows("https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVINValuesBatch/", options, {
        method: "POST", body: new URLSearchParams({ format: "json", data }), headers: { "content-type": "application/x-www-form-urlencoded" }
      });
      const retrievedAt = options.now?.() ?? new Date();
      for (const row of rows) {
        const vin = value(row, "VIN")?.toUpperCase();
        if (!vin || !unique.has(vin)) continue;
        if (decoded.has(vin)) { decoded.set(vin, { vin, status: "ERROR", error: "NHTSA returned multiple records for this VIN. Verify manually and retry." }); continue; }
        try { decoded.set(vin, { vin, status: "DECODED", result: decodeRow(row, vin, unique.get(vin), retrievedAt) }); }
        catch (error) { decoded.set(vin, { vin, status: "ERROR", error: message(error) }); }
      }
    } catch (error) { requestError = message(error); }
  }
  return inputRows.map(row => {
    if (row.error || !row.vin) return { vin: row.vin, status: "ERROR", error: row.error ?? "VIN is required." };
    if (conflicts.has(row.vin)) return { vin: row.vin, status: "ERROR", error: "Conflicting model-year hints for this VIN; resolve before decoding." };
    return decoded.get(row.vin) ?? { vin: row.vin, status: "ERROR", error: requestError ?? "NHTSA did not return a matching record for this VIN." };
  });
}
