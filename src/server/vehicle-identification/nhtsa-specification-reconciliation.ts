import { EnterpriseCommandConflictError } from "@/server/enterprise-command/domain";
import { normalizeCanonicalVin } from "@/server/vehicle-registry/domain";
import type { NhtsaDecodeResult } from "./nhtsa";

export type SpecificationVehicleIdentity = {
  vin: string | null; vinState: string; year: number | null; make: string | null; model: string | null;
  mergedIntoVehicleId: string | null; duplicateKey: string | null;
};

function nonblank(value: unknown) { return value !== null && value !== undefined && !(typeof value === "string" && !value.trim()); }
function normalized(value: unknown) { return typeof value === "string" ? value.trim().replace(/\s+/g, " ").toUpperCase() : value; }
function object(value: unknown, label: string): Record<string, unknown> {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw identityConflict(`Stored ${label} must be reviewed before enriching this vehicle.`);
  return value as Record<string, unknown>;
}
function identityConflict(message: string) { return new EnterpriseCommandConflictError(message, "VERSION_CONFLICT"); }

export function validateSpecificationVehicle(identity: SpecificationVehicleIdentity) {
  if (identity.mergedIntoVehicleId || identity.duplicateKey || identity.vinState !== "VALID" || !identity.vin) throw identityConflict("A valid, canonical vehicle VIN without a duplicate or merge exception is required.");
  let vin: string | null;
  try { vin = normalizeCanonicalVin({ vin: identity.vin }).normalized; } catch { throw identityConflict("Review the canonical VIN before enriching this vehicle."); }
  if (!vin || vin !== identity.vin || !Number.isInteger(identity.year) || !normalized(identity.make) || !normalized(identity.model)) throw identityConflict("Review the canonical VIN, year, make and model before enriching this vehicle.");
  return { vin, year: identity.year!, make: normalized(identity.make), model: normalized(identity.model) };
}

export function reconcileNhtsaSpecifications(identity: SpecificationVehicleIdentity, prior: unknown, decode: NhtsaDecodeResult) {
  const canonical = validateSpecificationVehicle(identity);
  if (decode.provider !== "NHTSA_VPIC" || decode.vin !== canonical.vin || decode.decoded.modelYear !== canonical.year || normalized(decode.decoded.make) !== canonical.make || normalized(decode.decoded.model) !== canonical.model) throw identityConflict("NHTSA VIN, year, make or model does not match the canonical vehicle. Review the vehicle identity before reconciling.");
  const previous = object(prior, "specification snapshot");
  const specifications = { ...object(previous.specifications, "specifications") };
  const fieldOrigins = { ...object(previous.fieldOrigins, "specification origins") };
  if ((nonblank(previous.vin) && normalized(previous.vin) !== canonical.vin) ||
      (nonblank(specifications.modelYear) && Number(specifications.modelYear) !== canonical.year) ||
      (nonblank(specifications.make) && normalized(specifications.make) !== canonical.make) ||
      (nonblank(specifications.model) && normalized(specifications.model) !== canonical.model)) throw identityConflict("The stored specification identity conflicts with the canonical vehicle. Review its source before reconciling.");

  const addedFields: string[] = [], preservedFields: string[] = [], conflicts: { field: string; stored: unknown; decoded: unknown }[] = [];
  for (const [field, decoded] of Object.entries(decode.decoded)) {
    if (!nonblank(decoded)) continue;
    const stored = specifications[field];
    // Existing observations are never displaced, even when a source has a deliberately blank value.
    if (nonblank(stored) || nonblank(fieldOrigins[field])) {
      preservedFields.push(field);
      if (normalized(stored) !== normalized(decoded)) conflicts.push({ field, stored: stored ?? null, decoded });
      continue;
    }
    specifications[field] = decoded;
    fieldOrigins[field] = { authority: "MANUFACTURER_SUBMITTED_VIN_DATA", source: decode.provider, sourceReference: decode.vin, retrievedAt: decode.retrievedAt, mappingVersion: decode.mappingVersion };
    addedFields.push(field);
  }
  const snapshot = {
    ...previous, vin: nonblank(previous.vin) ? previous.vin : canonical.vin, specifications, fieldOrigins,
    provider: nonblank(previous.provider) ? previous.provider : decode.provider,
    decodedAt: previous.decodedAt ?? (Object.keys(object(previous.specifications, "specifications")).length ? null : decode.retrievedAt),
    mappingVersion: previous.mappingVersion ?? decode.mappingVersion,
    warnings: previous.warnings ?? decode.warnings,
    lastReconciliation: { provider: decode.provider, retrievedAt: decode.retrievedAt, mappingVersion: decode.mappingVersion, warnings: decode.warnings, addedFields, conflicts },
  };
  return { snapshot, addedFields, preservedFields, conflicts, addedCount: addedFields.length, preservedCount: preservedFields.length, conflictCount: conflicts.length, reconciledAt: decode.retrievedAt };
}
