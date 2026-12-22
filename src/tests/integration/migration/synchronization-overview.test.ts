import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { getSynchronizationOverview } from "@/server/migration/synchronization-overview";
import { getSynchronizationFinancial } from "@/server/migration/synchronization-financial";
import { RUN_COLLECTIONS_DB, createCollectionsTestOrg } from "../collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("scoped synchronization overview", () => {
  it("counts the entire scoped backlog without writing evidence or exposing other companies", async () => {
    vi.stubEnv("CRM_NEXT", "DOGFOOD");
    try {
      const one = await createCollectionsTestOrg(), other = await createCollectionsTestOrg();
      const now = new Date("2026-12-21T18:00:00Z");
      await prisma.migrationException.createMany({ data: [one, other].map((org, i) => ({ organizationId: org.organizationId, sourceType: "FINANCIAL", sourceId: `fixture-${i}`, kind: "IMPORT_FAILURE", message: "Fixture only", evidence: {}, status: "OPEN" })) });
      await prisma.migrationImportJob.createMany({ data: [one, other].flatMap((org, i) => [
        { organizationId: org.organizationId, createdByUserId: org.owner.id, profileKey: "SUPPLEMENTARY", fileName: "Fixture expired.csv", fileHash: `expired-${i}`, reportDate: "2026-12-20", status: "QUEUED", stagedAt: new Date("2026-12-20T17:00:00Z"), payload: { synthetic: true } },
        { organizationId: org.organizationId, createdByUserId: org.owner.id, profileKey: "SUPPLEMENTARY", fileName: "Fixture retry.csv", fileHash: `retry-${i}`, reportDate: "2026-12-21", status: "FAILED", stagedAt: now, attempts: 1, failureCode: "TRANSIENT", payload: { synthetic: true } },
        { organizationId: org.organizationId, createdByUserId: org.owner.id, profileKey: "SUPPLEMENTARY", fileName: "Fixture validated.csv", fileHash: `ready-${i}`, reportDate: "2026-12-21", status: "READY", stagedAt: now },
      ]) });
      const events = await prisma.enterpriseAuditEvent.count({ where: { organizationId: one.organizationId } });
      const view = await getSynchronizationOverview(one.owner, now);
      expect(view.backlog).toMatchObject({ exceptions: { open: 1 }, jobs: { queued: 1, failed: 1, validated: 1, recoverableFailures: 1, expiredPendingPayloads: 1 } });
      expect(view.sources.map(s => s.state)).toEqual(["NO_EVIDENCE", "NO_EVIDENCE", "NO_EVIDENCE"]);
      expect(view.approveMoney).toBe(true);
      expect(await prisma.enterpriseAuditEvent.count({ where: { organizationId: one.organizationId } })).toBe(events);
      expect(await prisma.migrationImportJob.count({ where: { organizationId: one.organizationId, status: "QUEUED" } })).toBe(1);
      expect(await getSynchronizationFinancial(one.owner, one.organizationId)).toMatchObject({ counts: { all: 0 }, evidenceReady: false, cutoverLocked: true });
      await expect(getSynchronizationFinancial(one.owner, other.organizationId)).rejects.toMatchObject({ status: 409 });
      await expect(getSynchronizationOverview(null)).rejects.toMatchObject({ status: 401 });
      const denied = { ...one.owner, roles: [], duties: { all: [], direct: [], roleDefaults: [] } };
      await expect(getSynchronizationOverview(denied)).rejects.toMatchObject({ status: 403 });
      await expect(getSynchronizationFinancial(denied)).rejects.toMatchObject({ status: 403 });
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);
});
