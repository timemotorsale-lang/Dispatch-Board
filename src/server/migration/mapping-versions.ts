import type { Prisma, MigrationMappingVersion } from "@prisma/client";
import { CollectionsError } from "@/features/collections/config/permissions";
import { MIGRATION_KINDS, type MigrationKind } from "@/features/collections/domain/migration-readiness";
import { MAPPING_LABELS, MAPPING_PROFILES, mappingKind, validateColumnMap } from "@/features/collections/import/migration-mapping";
import { collectionsAccess } from "@/features/collections/server/access";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";

type Db = Prisma.TransactionClient;
const HISTORY_LIMIT = 30;
const sameMap = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([field, value]) => b[field] === value);

function serialize(row: MigrationMappingVersion) {
  const kind = mappingKind(row.profile);
  return { id: row.id, kind, version: row.version, columnMap: validateColumnMap(kind, row.columnMap), reason: row.reason, createdById: row.createdById, createdAt: row.createdAt.toISOString() };
}

export async function lockMigrationMapping(db: Db, organizationId: string, profile: MigrationKind) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`migration-mapping:${organizationId}:${profile}`}))`;
}

async function latest(db: Db, organizationId: string, profile: MigrationKind) {
  return db.migrationMappingVersion.findFirst({ where: { organizationId, profile }, orderBy: { version: "desc" } });
}

/** The current version is explicitly selected. A retired or foreign version is never silently substituted. */
export async function activeMappingForReview(db: Db, organizationId: string, kind: MigrationKind, mappingVersionId: unknown) {
  if (typeof mappingVersionId !== "string" || !mappingVersionId || mappingVersionId.length > 100) throw new CollectionsError("Choose a valid saved mapping version.");
  const current = await latest(db, organizationId, kind);
  if (!current || current.id !== mappingVersionId) throw new CollectionsError("This mapping is not the current version for your company and report. Refresh and preview again.", 409);
  return serialize(current);
}

export async function getActiveMigrationMappings(db: Db, organizationId: string) {
  const rows = await Promise.all(MIGRATION_KINDS.map(kind => latest(db, organizationId, kind)));
  return rows.flatMap(row => row ? [serialize(row)] : []);
}

export async function getMigrationMappingProfiles(actor: AuthenticatedUser | null) {
  return prisma.$transaction(async db => {
    const { organizationId } = await collectionsAccess(actor, "APPROVE_MONEY", db);
    const profiles = await Promise.all(MIGRATION_KINDS.map(async kind => {
      const rows = await db.migrationMappingVersion.findMany({ where: { organizationId, profile: kind }, orderBy: { version: "desc" }, take: HISTORY_LIMIT });
      const versions = rows.map(serialize);
      return { kind, label: MAPPING_LABELS[kind], fields: MAPPING_PROFILES[kind].fields, active: versions[0] ?? null, versions };
    }));
    return { profiles, historyLimit: HISTORY_LIMIT };
  }, { isolationLevel: "RepeatableRead" });
}

/** Append an immutable version. A concurrent edit fails closed and a repeated request is idempotent. */
export async function saveMigrationMapping(actor: AuthenticatedUser | null, input: { profile?: unknown; columnMap?: unknown; expectedVersion?: unknown; reason?: unknown }) {
  await collectionsAccess(actor, "APPROVE_MONEY");
  const kind = mappingKind(input.profile), columnMap = validateColumnMap(kind, input.columnMap);
  const expectedVersion = input.expectedVersion;
  if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= 2_147_483_647) throw new CollectionsError("Open the current mapping version before saving.");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 5 || reason.length > 500) throw new CollectionsError("Enter a mapping-change reason (5–500 characters).");
  return prisma.$transaction(async db => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", db);
    await lockMigrationMapping(db, access.organizationId, kind);
    const current = await latest(db, access.organizationId, kind);
    if (current?.version === expectedVersion + 1 && current.createdById === access.actor.id && current.reason === reason && sameMap(serialize(current).columnMap, columnMap)) return { mapping: serialize(current), duplicate: true };
    if ((current?.version ?? 0) !== expectedVersion) throw new CollectionsError("Another administrator changed this profile. Refresh and review the current version before saving.", 409);
    const saved = await db.migrationMappingVersion.create({ data: {
      organizationId: access.organizationId, profile: kind, version: expectedVersion + 1,
      columnMap, reason, createdById: access.actor.id
    } });
    await db.enterpriseAuditEvent.create({ data: {
      organizationId: access.organizationId, actorUserId: access.actor.id,
      domain: "DATA_MIGRATION", subjectType: "MIGRATION_MAPPING_VERSION", subjectId: saved.id,
      eventType: "MIGRATION_MAPPING_VERSION_SAVED", reason: "Administrator saved a company source-history column mapping.",
      priorValue: { version: expectedVersion }, newValue: { version: saved.version },
      metadata: { profile: kind, overrideCount: Object.keys(columnMap).length }, correlationId: saved.id
    } });
    return { mapping: serialize(saved), duplicate: false };
  }, { isolationLevel: "ReadCommitted" });
}
