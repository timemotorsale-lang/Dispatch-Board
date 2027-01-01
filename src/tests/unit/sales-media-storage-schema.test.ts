import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VEHICLE_EVIDENCE_CONTENT_TYPES, VEHICLE_EVIDENCE_MAX_BYTES } from "@/server/vehicle-360/domain";
import { SALES_VIDEO_MAX_BYTES, SALES_VIDEO_TYPES } from "@/server/vehicle-360/sales-media-domain";

const migration = readFileSync("prisma/migrations/20270101013000_allow_sales_media_video_evidence/migration.sql", "utf8");
describe("sales video evidence storage migration", () => {
  it("matches the governed upload MIME allowlist exactly", () => {
    const constraint = migration.match(/CHECK \("contentType" IN \(([^)]+)\)\)/)?.[1] ?? "";
    const types = [...constraint.matchAll(/'([^']+)'/g)].map(match => match[1]);
    expect(types.sort()).toEqual([...VEHICLE_EVIDENCE_CONTENT_TYPES].sort());
  });
  it("keeps the original non-video size limit and permits only the supported video formats at the higher limit", () => {
    const sizes = migration.match(/CASE WHEN "contentType" IN \(([^)]+)\) THEN (\d+) ELSE (\d+) END/);
    expect(sizes).not.toBeNull();
    expect([...sizes![1].matchAll(/'([^']+)'/g)].map(match => match[1]).sort()).toEqual([...SALES_VIDEO_TYPES].sort());
    expect(Number(sizes![2])).toBe(SALES_VIDEO_MAX_BYTES);
    expect(Number(sizes![3])).toBe(VEHICLE_EVIDENCE_MAX_BYTES);
    expect(migration).toContain('CHECK ("byteSize" BETWEEN 1 AND');
  });
  it("replaces only the two affected constraints inside a transaction", () => {
    expect([...migration.matchAll(/DROP CONSTRAINT "([^"]+)"/g)].map(match => match[1])).toEqual([
      "VehicleEvidenceObject_content_type_check", "VehicleEvidenceObject_byte_size_check"
    ]);
    expect(migration).toContain("BEGIN;");
    expect(migration).toContain("COMMIT;");
    expect(migration).not.toMatch(/\b(?:DELETE FROM|TRUNCATE|DROP TABLE|UPDATE "VehicleEvidenceObject")\b/i);
  });
});
