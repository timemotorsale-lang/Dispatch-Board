import { describe, expect, it } from "vitest";
import { inspectionEstimateDraft, inspectionEstimateFindings, validateInspectionEstimateSources } from "@/lib/inspection-estimate-transfer";

const inspection = { id: "inspect-1", version: 1, items: [{ key: "brakes", label: "Front brakes", result: "FAIL", notes: "Pads worn", measurement: "2 mm", evidence: ["photo-1"] }, { label: "Lights", result: "PASS" }, { label: "Tires", result: "ADVISORY" }] };
describe("inspection estimate source transfer", () => {
  it("prefills only recorded advisory and failed findings without automatic prices or approvals", () => {
    const findings = inspectionEstimateFindings(inspection);
    expect(findings.map(f => f.key)).toEqual(["DVI-inspect-1:0", "DVI-inspect-1:2"]);
    expect(inspectionEstimateDraft(findings[0])).toMatchObject({ lineKey: "DVI-inspect-1:0", description: "Front brakes \u2014 Pads worn \u2014 2 mm", plannedCorrection: "", unitPriceCents: 0, laborGuideMinutes: 0 });
    expect(findings[0].evidence).toEqual(["photo-1"]);
  });
  it("rejects forged, passed, or newly stale finding sources; permits existing source keys in a revision", () => {
    const keys = new Set<string>();
    expect(() => validateInspectionEstimateSources([{ key: "DVI-inspect-1:1" }], [inspection], inspection.id, keys)).toThrow("recorded advisory or failed finding");
    expect(() => validateInspectionEstimateSources([{ key: "DVI-other-order:0" }], [inspection], inspection.id, keys)).toThrow();
    expect(() => validateInspectionEstimateSources([{ key: "DVI-inspect-1:0" }], [inspection], "inspect-2", keys)).toThrow("revised");
    expect(() => validateInspectionEstimateSources([{ key: "DVI-inspect-1:0" }], [inspection], "inspect-2", new Set(["DVI-inspect-1:0"]))).not.toThrow();
  });
  it("rejects duplicate findings across inspection revisions", () => {
    const revised = { ...inspection, id: "inspect-2", version: 2 };
    expect(() => validateInspectionEstimateSources([{ key: "DVI-inspect-2:0" }], [inspection, revised], revised.id, new Set(["DVI-inspect-1:0"]))).toThrow("already has an estimate line");
  });
});
