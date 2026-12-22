import { describe, expect, it } from "vitest";
import { prisma } from "@/server/db/client";
import { createCollectionsTestOrg, RUN_COLLECTIONS_DB } from "./collections-helpers";
import { getMigrationMappingProfiles, saveMigrationMapping } from "@/server/migration/mapping-versions";
import { previewMigrationReview, recordMigrationReview } from "@/features/collections/server/migration-readiness";

const notesMap = { externalAccountId: "Contract Ref", date: "Activity day", reference: "Log identity" };
const reason = "Align note extract source headings";
const base = { profile: "NOTES", expectedVersion: 0, columnMap: notesMap, reason };
const source = {
  kind: "NOTES", through: "2026-12-20", sourceLocator: "fixture-source", declaredRows: 1, fileName: "note-inventory.csv",
  bytes: new TextEncoder().encode("Contract Ref,Activity day,Log identity\nFIXTURE-1,2026-12-19,NOTE-1\n")
};

describe.runIf(RUN_COLLECTIONS_DB)("durable migration mapping integration", () => {
  it("isolates organizations, persists versions, prevents duplicate writes and resolves concurrent changes", async () => {
    const a = await createCollectionsTestOrg(), b = await createCollectionsTestOrg();
    const first = await saveMigrationMapping(a.owner, base);
    const retry = await saveMigrationMapping(a.owner, base);
    expect(retry).toEqual({ mapping: first.mapping, duplicate: true });
    await expect(saveMigrationMapping({ ...a.owner, roles: ["Collections"] }, base)).rejects.toThrow(/permission/);
    const other = await saveMigrationMapping(b.owner, base);
    expect(other.mapping.id).not.toBe(first.mapping.id);
    expect((await getMigrationMappingProfiles(a.owner)).profiles.find(p => p.kind === "NOTES")?.versions.map(v => v.id)).toEqual([first.mapping.id]);
    const attempted = await Promise.allSettled([
      saveMigrationMapping(a.owner, { ...base, expectedVersion: 1, reason: "Correction one", columnMap: { date: "New day" } }),
      saveMigrationMapping(a.owner, { ...base, expectedVersion: 1, reason: "Correction two", columnMap: { date: "Other day" } })
    ]);
    expect(attempted.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(attempted.filter(r => r.status === "rejected")).toHaveLength(1);
    expect(await prisma.migrationMappingVersion.count({ where: { organizationId: a.organizationId, profile: "NOTES" } })).toBe(2);
    expect(await prisma.enterpriseAuditEvent.count({ where: { organizationId: a.organizationId, eventType: "MIGRATION_MAPPING_VERSION_SAVED" } })).toBe(2);
  });

  it("binds reviewed source evidence to a mapping version and never changes the financial records", async () => {
    const a = await createCollectionsTestOrg(), b = await createCollectionsTestOrg();
    const first = (await saveMigrationMapping(a.owner, base)).mapping;
    await expect(previewMigrationReview(b.owner, { ...source, mappingVersionId: first.id })).rejects.toThrow(/not the current version/);
    await expect(previewMigrationReview(a.owner, { ...source, mappingVersionId: first.id, columnMap: notesMap })).rejects.toThrow(/not both/);
    const preview = await previewMigrationReview(a.owner, { ...source, mappingVersionId: first.id });
    expect(preview.summary).toMatchObject({ mappingVersion: { id: first.id, version: 1 }, columns: notesMap, declaredRows: 1, exceptions: 1, qualified: false });
    const second = (await saveMigrationMapping(a.owner, { ...base, expectedVersion: 1, reason: "Reverify exact header selection" })).mapping;
    await expect(recordMigrationReview(a.owner, { ...source, mappingVersionId: first.id, previousId: preview.previousId, token: preview.token, confirmed: true })).rejects.toThrow(/not the current version/);
    await expect(recordMigrationReview(a.owner, { ...source, mappingVersionId: second.id, previousId: preview.previousId, token: preview.token, confirmed: true })).rejects.toThrow(/changed/);
    const next = await previewMigrationReview(a.owner, { ...source, mappingVersionId: second.id });
    const recorded = await recordMigrationReview(a.owner, { ...source, mappingVersionId: second.id, previousId: next.previousId, token: next.token, confirmed: true });
    const evidence = await prisma.collectionAccountEvent.findUniqueOrThrow({ where: { id: recorded.reviewId } });
    expect(evidence.after).toMatchObject({ summary: { mappingVersion: { id: second.id, version: 2 }, qualified: false } });
    expect(await prisma.collectionAccount.count({ where: { organizationId: a.organizationId } })).toBe(0);
    expect(await prisma.ledgerTransaction.count({ where: { organizationId: a.organizationId } })).toBe(0);
    expect(await prisma.collectionAccountEvent.count({ where: { organizationId: a.organizationId, type: "MIGRATION_SOURCE_FILE_REVIEW" } })).toBe(1);
  });
});
