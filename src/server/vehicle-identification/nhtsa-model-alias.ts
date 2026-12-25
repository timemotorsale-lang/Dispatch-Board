/** Curated, year-specific mappings. No fuzzy matching, prefix inference, or cross-variant union. */
export type VehicleModelIdentity = { make: string; model: string; year: number };
export type NhtsaCatalogVariant = { id: string; label: string; sourceModel: string };
const clarity2018 = [
  { id: "PHEV", label: "Plug-in hybrid (gasoline + electric)", sourceModel: "CLARITY PLUG-IN HYBRID" },
  { id: "BEV", label: "Battery electric", sourceModel: "CLARITY ELECTRIC" },
  { id: "FCV", label: "Hydrogen fuel cell", sourceModel: "CLARITY FUEL CELL" },
] as const;
export const NHTSA_MODEL_ALIAS_VERSION = "2026-12-23.1";
export type CatalogModelMatch = {
  status: "EXACT" | "CONFIRM_VARIANT" | "VIN_CONFIGURATION" | "STAFF_CONFIRMED";
  sourceModel: string; variantId: string | null; options: readonly NhtsaCatalogVariant[]; evidence: string | null; ruleVersion: string | null;
};
const normalize = (value: unknown) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").toUpperCase() : "";
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function catalogModelVariants(input: VehicleModelIdentity): readonly NhtsaCatalogVariant[] {
  return input.year === 2018 && normalize(input.make) === "HONDA" && normalize(input.model) === "CLARITY" ? clarity2018 : [];
}

// Accept only the server-read canonical snapshot, not a browser-supplied field, trim or concern.
export function verifiedCatalogConfiguration(input: VehicleModelIdentity, vehicle: unknown): string | null {
  if (!catalogModelVariants(input).length) return null;
  const row = object(vehicle), snapshot = object(row.specificationSnapshot), specs = object(snapshot.specifications), origins = object(snapshot.fieldOrigins);
  const vin = normalize(row.vin);
  if (row.vinState !== "VALID" || row.mergedIntoVehicleId || row.duplicateKey || !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin) || snapshot.vin !== vin || row.year !== input.year || normalize(row.make) !== normalize(input.make) || normalize(row.model) !== normalize(input.model)) return null;
  if (specs.modelYear !== input.year || normalize(specs.make) !== normalize(input.make) || normalize(specs.model) !== normalize(input.model)) return null;
  const conflicts = object(snapshot.lastReconciliation).conflicts;
  if (Array.isArray(conflicts) && conflicts.some(conflict => ["electrificationLevel", "fuelTypePrimary", "fuelTypeSecondary", "model", "make", "modelYear"].includes(String(object(conflict).field)))) return null;
  const origin = object(origins.electrificationLevel);
  if (origin.authority !== "MANUFACTURER_SUBMITTED_VIN_DATA" || origin.source !== "NHTSA_VPIC" || origin.sourceReference !== vin) return null;
  const level = normalize(specs.electrificationLevel);
  const types: Record<string, string> = {
    "PHEV": "PHEV", "PHEV (PLUG-IN HYBRID ELECTRIC VEHICLE)": "PHEV", "PLUG-IN HYBRID ELECTRIC VEHICLE (PHEV)": "PHEV", "PLUG-IN HYBRID ELECTRIC VEHICLE": "PHEV",
    "BEV": "BEV", "BEV (BATTERY ELECTRIC VEHICLE)": "BEV", "BATTERY ELECTRIC VEHICLE (BEV)": "BEV", "BATTERY ELECTRIC VEHICLE": "BEV",
    "FCV": "FCV", "FCEV": "FCV", "FCEV (FUEL CELL ELECTRIC VEHICLE)": "FCV", "FUEL CELL ELECTRIC VEHICLE (FCEV)": "FCV", "FUEL CELL VEHICLE (FCV)": "FCV", "FUEL CELL ELECTRIC VEHICLE": "FCV",
  };
  const type = types[level];
  if (!type) return null;
  // Staff observations can contradict a decode; require review rather than overriding them.
  const fuels = [normalize(specs.fuelTypePrimary), normalize(specs.fuelTypeSecondary)].filter(Boolean);
  if ((type !== "FCV" && fuels.some(fuel => fuel.includes("HYDROGEN"))) || (type !== "PHEV" && fuels.some(fuel => /GASOLINE|DIESEL/.test(fuel)))) return null;
  return type;
}

export function resolveCatalogModel(input: VehicleModelIdentity & { catalogVariant?: string; verifiedConfiguration?: string | null }): CatalogModelMatch {
  const options = catalogModelVariants(input), sourceModel = normalize(input.model);
  const verified = options.find(option => option.id === input.verifiedConfiguration);
  const selected = options.find(option => option.id === input.catalogVariant);
  if (input.catalogVariant !== undefined && !selected) throw new Error("Invalid catalog variant for this vehicle year, make and model.");
  if (verified && selected && verified.id !== selected.id) throw new Error("Selected variant conflicts with the VIN-derived configuration. Review the vehicle specifications first.");
  const match = verified ?? selected;
  if (match) return { status: verified ? "VIN_CONFIGURATION" : "STAFF_CONFIRMED", sourceModel: match.sourceModel, variantId: match.id, options, ruleVersion: NHTSA_MODEL_ALIAS_VERSION, evidence: verified ? "VIN-derived configuration" : "Staff-confirmed research selection" };
  return { status: options.length ? "CONFIRM_VARIANT" : "EXACT", sourceModel, variantId: null, options, ruleVersion: options.length ? NHTSA_MODEL_ALIAS_VERSION : null, evidence: null };
}
