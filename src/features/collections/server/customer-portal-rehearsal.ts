import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { CollectionsError } from "../config/permissions";
import { portalRehearsalChecks, runPortalRehearsal } from "../domain/customer-portal-rehearsal";
import { collectionsAccess, recordAccountEvent } from "./access";

const EVENT = "CUSTOMER_PORTAL_LIFECYCLE_REHEARSAL";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type EvidenceRow = { id: string; occurredAt: Date; after: Prisma.JsonValue | null };
function summary(row: EvidenceRow) {
  const evidence = row.after;
  const checks = evidence && typeof evidence === "object" && !Array.isArray(evidence) && evidence.version === 1 && evidence.syntheticOnly === true ? evidence.checks : null;
  const labels = Object.entries(portalRehearsalChecks);
  const result = labels.map(([key, label]) => ({ label, passed: Boolean(checks && typeof checks === "object" && !Array.isArray(checks) && checks[key] === true) }));
  return { id: row.id, recordedAt: row.occurredAt.toISOString(), checks: result, passed: result.every(check => check.passed) };
}

export async function getCustomerPortalRehearsals(actor: AuthenticatedUser | null) {
  const access = await collectionsAccess(actor, "EDIT_SETTINGS");
  const rows = await prisma.collectionAccountEvent.findMany({
    where: { organizationId: access.organizationId, type: EVENT, accountId: null },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 5,
    select: { id: true, occurredAt: true, after: true }
  });
  return rows.map(summary);
}

export async function saveCustomerPortalRehearsal(actor: AuthenticatedUser | null, input: Record<string, unknown>) {
  if (typeof input.requestId !== "string" || !UUID.test(input.requestId) || Object.keys(input).length !== 1) throw new CollectionsError("Invalid rehearsal request. Refresh and try again.");
  const requestId = input.requestId.toLowerCase();
  return prisma.$transaction(async tx => {
    const access = await collectionsAccess(actor, "EDIT_SETTINGS", tx);
    const org = access.organizationId;
    // Duplicate clicks and concurrent retries may not create additional records.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`collections-portal-rehearsal:${org}`}))`;
    const existing = await tx.collectionAccountEvent.findFirst({
      where: { organizationId: org, accountId: null, type: EVENT, reason: requestId },
      select: { id: true, occurredAt: true, after: true }
    });
    if (existing) return summary(existing);
    const result = runPortalRehearsal(new Date());
    // Evidence is organization-scoped but deliberately not attached to any
    // account. Never read this journal as a source of active credentials.
    const row = await recordAccountEvent(tx, {
      organizationId: org, accountId: null, userId: access.actor.id, type: EVENT, reason: requestId,
      after: { version: 1, syntheticOnly: true, ...result }
    });
    return summary(row);
  });
}
