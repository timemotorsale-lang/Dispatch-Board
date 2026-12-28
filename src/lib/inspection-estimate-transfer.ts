/** Stable provenance belongs to a saved inspection version, not free-text descriptions. */
export const INSPECTION_ESTIMATE_PREFIX = "DVI-";
export type InspectionEstimateFinding = { key: string; itemIdentity: string; label: string; result: "ADVISORY" | "FAIL"; notes: string; measurement: string; evidence: string[] };
export type InspectionEstimateSource = { id: string; version: number; items?: unknown };

export function inspectionEstimateFindings(inspection?: InspectionEstimateSource): InspectionEstimateFinding[] {
  if (!inspection || !/^[a-zA-Z0-9-]{1,75}$/.test(inspection.id) || !Array.isArray(inspection.items)) return [];
  return inspection.items.flatMap((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    if ((row.result !== "ADVISORY" && row.result !== "FAIL") || typeof row.label !== "string" || !row.label.trim()) return [];
    return [{ key: `${INSPECTION_ESTIMATE_PREFIX}${inspection.id}:${index}`, label: row.label.trim(), itemIdentity: [typeof row.key === "string" ? row.key.trim() : "", row.label.trim().toLowerCase()].join("|"), result: row.result, notes: typeof row.notes === "string" ? row.notes.trim() : "", measurement: typeof row.measurement === "string" ? row.measurement.trim() : "", evidence: Array.isArray(row.evidence) ? row.evidence.filter((item): item is string => typeof item === "string") : [] }];
  });
}

export function inspectionEstimateDraft(finding: InspectionEstimateFinding) {
  return { lineKey: finding.key, lineType: "LABOR" as const, description: [finding.label, finding.notes, finding.measurement].filter(Boolean).join(" — ").slice(0, 500), plannedCorrection: "", quantity: 1, unitPriceCents: 0, taxable: false, workTypeCode: "GENERAL_REPAIR", laborGuideMinutes: 0, partNumber: "", laborLineKey: "" };
}

export function inspectionKeySource(key: string): string | null {
  return /^DVI-([a-zA-Z0-9-]{1,75}):[0-9]+$/.exec(key)?.[1] ?? null;
}

export function transferredFindingIdentities(inspections: InspectionEstimateSource[], keys: ReadonlySet<string>) {
  return new Set(inspections.flatMap(inspection => inspectionEstimateFindings(inspection).filter(finding => keys.has(finding.key)).map(finding => finding.itemIdentity)));
}

/** Verify every DVI line has real, eligible evidence on this repair order. Existing source keys survive revisions. */
export function validateInspectionEstimateSources(lines: {key:string}[], inspections: InspectionEstimateSource[], latestId: string | undefined, previousKeys: ReadonlySet<string>) {
  const available = new Map(inspections.flatMap(inspection => inspectionEstimateFindings(inspection).map(item => [item.key, item] as const)));
  const previouslyTransferred = transferredFindingIdentities(inspections, previousKeys);
  const seen = new Set<string>();
  for (const {key} of lines) {
    if (!key.startsWith(INSPECTION_ESTIMATE_PREFIX)) continue;
    const source = inspectionKeySource(key);
    const finding = available.get(key);
    if (!source || !finding) throw new Error("Inspection estimate line must reference a recorded advisory or failed finding on this repair order.");
    if (source !== latestId && !previousKeys.has(key)) throw new Error("The inspection was revised. Review the latest findings before transferring new estimate lines.");
    if (seen.has(finding.itemIdentity) || (!previousKeys.has(key) && previouslyTransferred.has(finding.itemIdentity))) throw new Error("This inspection finding already has an estimate line. Review the existing line before revising it.");
    seen.add(finding.itemIdentity);
  }
}
