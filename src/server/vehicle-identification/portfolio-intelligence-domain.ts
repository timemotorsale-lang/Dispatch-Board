import { resolveCatalogModel, verifiedCatalogConfiguration } from "./nhtsa-model-alias";

export type PortfolioScope = "acquisition" | "inventory";
export type PortfolioCoverage = "IDENTITY_REQUIRED" | "CONFIGURATION_REQUIRED" | "SOURCE_UNAVAILABLE" | "INDEX_MATCHED" | "NO_INDEX_MATCH";
export type PortfolioRecall = "NO_CHECK" | "IDENTITY_CHANGED" | "OPEN_REPORTED" | "NOT_OPEN_REPORTED" | "UNDETERMINED";
export type PortfolioVehicle = {
  id: string; vehicleNumber: string; year: number | null; make: string | null; model: string | null;
  status: string; vin: string | null; vinState: string; duplicateKey: string | null; mergedIntoVehicleId: string | null;
  specificationSnapshot: unknown;
  intelligenceReviews: { status: string; source: string; createdAt: Date; snapshot: unknown }[];
};
export type PortfolioSubject = {
  id: string; reference: string | null; workflowStatus: string; locationId: string; locationName: string;
  vehicle: PortfolioVehicle;
};
export type PortfolioIndex = {
  stale: boolean;
  match: (identity: {year:number; make:string; model:string}) => { communications: boolean | null; investigations: boolean | null };
};
const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const normalized = (value: string | null | undefined) => (value ?? "").trim().replace(/\s+/g, " ");

export function hasPortfolioIdentity(v: PortfolioVehicle) {
  return v.status === "ACTIVE" && v.vinState === "VALID" && /^[A-HJ-NPR-Z0-9]{17}$/.test(v.vin ?? "")
    && !v.duplicateKey && !v.mergedIntoVehicleId && Number.isInteger(v.year) && v.year! >= 1886
    && !!normalized(v.make) && !!normalized(v.model);
}

export function assessPortfolioSubject(subject: PortfolioSubject, index: PortfolioIndex, now = new Date()) {
  const v = subject.vehicle;
  const identityValid = hasPortfolioIdentity(v);
  let coverage: PortfolioCoverage = "IDENTITY_REQUIRED", sourceModel: string | null = null;
  let matches: ReturnType<PortfolioIndex["match"]> = { communications: null, investigations: null };
  if (identityValid) {
    const identity = {year:v.year!,make:v.make!,model:v.model!};
    const match = resolveCatalogModel({...identity,verifiedConfiguration:verifiedCatalogConfiguration(identity,v)});
    if (match.status === "CONFIRM_VARIANT") coverage = "CONFIGURATION_REQUIRED";
    else {
      sourceModel = match.sourceModel;
      matches = index.match({...identity,model:sourceModel});
      coverage = matches.communications === null || matches.investigations === null ? "SOURCE_UNAVAILABLE"
        : matches.communications || matches.investigations ? "INDEX_MATCHED" : "NO_INDEX_MATCH";
    }
  }
  const latest = subject.vehicle.intelligenceReviews[0];
  let recall: PortfolioRecall = "NO_CHECK", recallDate: string | null = null;
  if (latest && latest.createdAt <= now) {
    recall = !identityValid || object(latest.snapshot).vin !== v.vin ? "IDENTITY_CHANGED"
      : !["NHTSA_VIN_LOOKUP", "OEM_DEALER"].includes(latest.source) ? "UNDETERMINED"
      : latest.status === "OPEN_REPORTED" ? "OPEN_REPORTED"
      : latest.status === "NOT_OPEN_REPORTED" ? "NOT_OPEN_REPORTED" : "UNDETERMINED";
    recallDate = latest.createdAt.toISOString();
  }
  const needsAttention = !["INDEX_MATCHED", "NO_INDEX_MATCH"].includes(coverage) || index.stale || recall !== "NOT_OPEN_REPORTED";
  return { id:subject.id, reference:subject.reference ?? v.vehicleNumber, workflowStatus:subject.workflowStatus,
    locationId:subject.locationId, locationName:subject.locationName, vehicleId:v.id, vehicleNumber:v.vehicleNumber,
    vehicleLabel:[v.year,normalized(v.make),normalized(v.model)].filter(Boolean).join(" ") || "Identity incomplete",
    coverage, sourceModel, matches, recall, recallDate, needsAttention };
}

export type PortfolioRow = ReturnType<typeof assessPortfolioSubject>;
export function summarizePortfolio(subjects: PortfolioSubject[], index: PortfolioIndex, now = new Date()) {
  const rows = subjects.map(s=>assessPortfolioSubject(s,index,now));
  const coverage: Record<PortfolioCoverage,number> = { IDENTITY_REQUIRED:0,CONFIGURATION_REQUIRED:0,SOURCE_UNAVAILABLE:0,INDEX_MATCHED:0,NO_INDEX_MATCH:0 };
  const recall: Record<PortfolioRecall,number> = { NO_CHECK:0,IDENTITY_CHANGED:0,OPEN_REPORTED:0,NOT_OPEN_REPORTED:0,UNDETERMINED:0 };
  for (const row of rows) { coverage[row.coverage]++; recall[row.recall]++; }
  return { rows, total:rows.length, coverage, recall, attention:rows.filter(row=>row.needsAttention).length };
}
