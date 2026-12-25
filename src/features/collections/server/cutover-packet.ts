import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { CollectionsError } from "../config/permissions";
import { cutoverPacketChecks, packetState, parseCutoverPacketInput, type PacketFacts, type PacketInput } from "../domain/cutover-packet";
import { collectionsAccess } from "./access";
import { getCutoverReadiness } from "./cutover-readiness";
import { getCollectionsPortfolio } from "./portfolio-report";
import { getShadowPostingFreeze, lockShadowPostingWrites } from "./period-control";
import { getMigrationReviewStatuses } from "./migration-readiness";

const EVENT = "COLLECTIONS_CUTOVER_PLANNING_PACKET";
const CONTROL_EVENTS = ["SHADOW_DAILY_CLOSE_REVIEW", "SHADOW_TENDER_EVIDENCE", "SHADOW_DAY_SEAL", "STANDALONE_CLOSE_REVIEW", "SHADOW_GL_MAPPING_APPROVED", "STANDALONE_GL_MAPPING_APPROVED", "SHADOW_GL_DRAFT_EXPORTED", "STANDALONE_GL_DRAFT_EXPORTED", "SETTLEMENT_BATCH_REVIEW"];
// JSONB may reorder object keys. Hash canonical JSON so reading a stored packet
// never changes its identity merely because PostgreSQL uses a different key order.
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value, (_key, entry: unknown) => entry && typeof entry === "object" && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) : entry)).digest("hex");
type Db = Prisma.TransactionClient;
type Snapshot = { version: 1; date: string; systemOfRecord: string; facts: PacketFacts; evidence: { reconciliation: string | null; portfolio: string; policy: string; reviews: (string | null)[]; freeze: string | null; migration: unknown; financialControlEventDigest: string } };
type Payload = { version: 1; input: PacketInput; snapshot: Snapshot };

async function loadSnapshot(db: Db, actor: AuthenticatedUser, org: string) {
  const [readiness, portfolio, freeze, migration, controls] = await Promise.all([
    getCutoverReadiness(actor, db), getCollectionsPortfolio(actor, "exceptions", 1, "", db), getShadowPostingFreeze(db, org), getMigrationReviewStatuses(db, org),
    db.collectionAccountEvent.findMany({ where: { organizationId: org, type: { in: CONTROL_EVENTS } }, select: { id: true, type: true }, orderBy: { id: "asc" }, take: 50_001 }),
  ]);
  if (controls.length > 50_000) throw new CollectionsError("Financial control history exceeds the planning worksheet capacity. A complete evidence inventory is required; no partial packet was created.", 409);
  const gate = readiness.reconciliation.gate;
  const requiredMigration = ["CONTRACTS", "PAYMENTS"];
  const facts: PacketFacts = {
    currentImportDate: readiness.reconciliation.asOfDate, reconciliationMet: gate.met, coveredDays: gate.daysCovered, requiredDays: gate.daysNeeded,
    unreconciled: gate.unexplainedAccounts, missingProvenance: gate.missingProvenance, portfolioExceptions: portfolio.exceptions, priorAccounts: portfolio.totals.prior.count,
    standaloneAccounts: portfolio.totals.standalone.count, standaloneKnown: portfolio.totals.standalone.known, policyReviewed: readiness.topics.filter(t => t.status === "RECORDED").length, policyRequired: readiness.topics.length,
    frozenThrough: freeze?.throughDate ?? null, lastRequiredDate: gate.days.map(d => d.date).sort().at(-1) ?? null,
    migrationMatched: migration.filter(m => requiredMigration.includes(m.kind) && m.status === "CURRENT_MATCHED" && readiness.reconciliation.asOfDate && m.through && m.through >= readiness.reconciliation.asOfDate).length, migrationRequired: requiredMigration.length,
  };
  const snapshot: Snapshot = { version: 1, date: readiness.today, systemOfRecord: readiness.systemOfRecord, facts, evidence: { reconciliation: readiness.reconciliation.evidenceFingerprint, portfolio: portfolio.evidenceFingerprint, policy: readiness.policy.fingerprint, reviews: readiness.topics.map(t => t.history[0]?.id ?? null), freeze: freeze?.id ?? null, migration: migration.map(({ kind, status, reviewId, through, sourceHash, activeExceptions }) => ({ kind, status, reviewId, through, sourceHash, activeExceptions })), financialControlEventDigest: hash(controls) } };
  return { snapshot, checks: cutoverPacketChecks(facts), fingerprint: hash(snapshot) };
}

function readPacket(event: { id: string; userId: string | null; occurredAt: Date; after: Prisma.JsonValue | null }) {
  const data = event.after as unknown as Payload | null;
  if (!data || data.version !== 1 || !data.input || !data.snapshot || data.snapshot.version !== 1 || !data.snapshot.facts || !data.snapshot.evidence || hash(data.snapshot) !== data.input.fingerprint) throw new CollectionsError("Stored planning packet is invalid. Ask an administrator to review the audit evidence.", 409);
  // A persisted planning date may now be past; verify its shape against the captured date.
  const input = parseCutoverPacketInput({ ...data.input, confirmed: true }, data.snapshot.date);
  return { id: event.id, userId: event.userId, recordedAt: event.occurredAt.toISOString(), input, snapshot: data.snapshot };
}

async function loadPackets(db: Db, organizationId: string) {
  const events = await db.collectionAccountEvent.findMany({ where: { organizationId, accountId: null, type: EVENT }, orderBy: [{ occurredAt: "desc" }, { id: "desc" }], take: 30, select: { id: true, occurredAt: true, userId: true, after: true } });
  return events.map(readPacket);
}

export async function getCutoverPacket(actor: AuthenticatedUser | null) {
  return prisma.$transaction(async tx => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", tx);
    await lockShadowPostingWrites(tx, access.organizationId);
    const [data, packets] = await Promise.all([loadSnapshot(tx, access.actor, access.organizationId), loadPackets(tx, access.organizationId)]);
    return { ...data, packets: packets.map((p, index) => ({ ...p, status: packetState(p.input.action, p.input.fingerprint, data.fingerprint, index === 0) })) };
  }, { isolationLevel: "RepeatableRead", timeout: 120_000 });
}

export async function saveCutoverPacket(actor: AuthenticatedUser | null, raw: Record<string, unknown>) {
  return prisma.$transaction(async tx => {
    const access = await collectionsAccess(actor, "APPROVE_MONEY", tx);
    await lockShadowPostingWrites(tx, access.organizationId);
    const [data, packets] = await Promise.all([loadSnapshot(tx, access.actor, access.organizationId), loadPackets(tx, access.organizationId)]);
    let input: PacketInput;
    try { input = parseCutoverPacketInput(raw, data.snapshot.date); } catch (error) { throw new CollectionsError(error instanceof Error ? error.message : "Invalid planning packet."); }
    const latest = packets[0];
    if (latest?.userId === access.actor.id && hash(latest.input) === hash(input)) return { ok: true, message: "This planning record was already saved.", id: latest.id };
    if (input.fingerprint !== data.fingerprint || input.expectedId !== (latest?.id ?? null)) throw new CollectionsError("Evidence or the planning record changed. Reload the current worksheet.", 409);
    if (input.action === "WITHDRAW" && latest?.input.action !== "CAPTURE") throw new CollectionsError("There is no current planning record to withdraw.", 409);
    const payload: Payload = { version: 1, input, snapshot: data.snapshot };
    const event = await tx.collectionAccountEvent.create({ data: { organizationId: access.organizationId, accountId: null, userId: access.actor.id, type: EVENT, reason: input.action, occurredAt: new Date(Math.max(Date.now(), latest ? Date.parse(latest.recordedAt) + 1 : 0)), after: JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue } });
    return { ok: true, message: input.action === "WITHDRAW" ? "Planning packet withdrawn. Financial authority remains unchanged." : "Internal planning packet captured. This is not authorization to switch systems.", id: event.id };
  }, { isolationLevel: "Serializable", timeout: 120_000 }).catch((error: unknown) => {
    if (error && typeof error === "object" && "code" in error && error.code === "P2034") throw new CollectionsError("Evidence changed during the review. Reload and capture the current packet again.", 409);
    throw error;
  });
}
