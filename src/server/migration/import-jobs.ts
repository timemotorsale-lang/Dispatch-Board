import { createHash, randomUUID } from "node:crypto";
import { Prisma, type MigrationImportJob } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { toAuthenticatedUser, type AuthenticatedUser } from "@/server/auth/store";
import { collectionsAccess } from "@/features/collections/server/access";
import { CollectionsError } from "@/features/collections/config/permissions";
import { matchSupplemental, supplementalSummary } from "@/features/collections/import/supplemental";
import { DirectoryImportError, resolveCustomerDirectoryImportScope } from "@/server/crm-next/customer-directory-import";
import { classifyDirectory, directorySummary } from "@/server/crm-next/customer-directory-import-parser";
import { JOB_LEASE_MS, JOB_MAX_ATTEMPTS, JOB_MAX_PAYLOAD_BYTES, JOB_MAX_PENDING, JOB_PAYLOAD_TTL_MS, JOB_PROFILES, MigrationJobError, canRetryJob, expandIdentityRows, stageReport, type JobInput, type JobProfile, type JobSummary, type JobView, type StagePayload } from "./import-job-domain";

type JobScope = { organizationId: string; profiles: JobProfile[] };
type Db = Prisma.TransactionClient;
const META = { domain: "DATA_MIGRATION", subjectType: "MIGRATION_IMPORT_JOB" };
const jobSelect = { id: true, profileKey: true, fileName: true, reportDate: true, status: true, summary: true, failureCode: true, attempts: true, createdAt: true, stagedAt: true, updatedAt: true, finishedAt: true } as const;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const expiredBefore = (now: Date) => new Date(now.getTime() - JOB_PAYLOAD_TTL_MS);

async function accessProfile(actor: AuthenticatedUser | null, profile: JobProfile) {
  try {
    return profile === "CRM_DIRECTORY" ? await resolveCustomerDirectoryImportScope(actor) : await collectionsAccess(actor, "IMPORT");
  } catch (error) {
    if (error instanceof DirectoryImportError || error instanceof CollectionsError) throw new MigrationJobError(error.message, error.status);
    throw error;
  }
}

export async function migrationJobScope(actor: AuthenticatedUser | null): Promise<JobScope> {
  if (!actor?.isActive) throw new MigrationJobError("Sign in with an active staff account.", 401);
  const authorized: { profile: JobProfile; organizationId: string }[] = [];
  for (const profile of JOB_PROFILES) {
    try { authorized.push({ profile, organizationId: (await accessProfile(actor, profile)).organizationId }); }
    catch (error) { if (!(error instanceof MigrationJobError && [401, 403, 404].includes(error.status))) throw error; }
  }
  if (!authorized.length || new Set(authorized.map(a => a.organizationId)).size !== 1) throw new MigrationJobError("A single authorized company assignment is required for migration jobs.", 403);
  return { organizationId: authorized[0].organizationId, profiles: authorized.map(a => a.profile) };
}

function publicJob(job: Pick<MigrationImportJob, keyof typeof jobSelect>, now = new Date()): JobView {
  return { id: job.id, profileKey: job.profileKey as JobProfile, fileName: job.fileName, reportDate: job.reportDate, status: job.status, summary: job.summary as JobSummary | null, failureCode: job.failureCode, attempts: job.attempts, createdAt: job.createdAt.toISOString(), stagedAt: job.stagedAt.toISOString(), updatedAt: job.updatedAt.toISOString(), finishedAt: job.finishedAt?.toISOString() ?? null, canRetry: canRetryJob(job, now), canCancel: ["QUEUED", "RUNNING"].includes(job.status) || canRetryJob(job, now) };
}

function scoped(scope: JobScope): Prisma.MigrationImportJobWhereInput {
  return { organizationId: scope.organizationId, profileKey: { in: scope.profiles } };
}

async function audit(tx: Db, job: { id: string; organizationId: string; createdByUserId: string }, event: string, reason: string, data: Record<string, unknown>, actorUserId = job.createdByUserId) {
  await tx.enterpriseAuditEvent.create({ data: { ...META, organizationId: job.organizationId, actorUserId, subjectId: job.id, eventType: event, reason, metadata: json(data), correlationId: job.id } });
}

export async function listMigrationJobs(actor: AuthenticatedUser | null) {
  const scope = await migrationJobScope(actor);
  const jobs = await prisma.migrationImportJob.findMany({ where: scoped(scope), orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100, select: jobSelect });
  return { profiles: scope.profiles, jobs: jobs.map(job => publicJob(job)) };
}

export async function enqueueMigrationJob(actor: AuthenticatedUser | null, input: JobInput) {
  if (!JOB_PROFILES.includes(input.profileKey)) throw new MigrationJobError("Unsupported validation profile.");
  const access = await accessProfile(actor, input.profileKey);
  const fileName = input.fileName.trim().slice(0, 200);
  const staged = await stageReport({ ...input, fileName });
  if (Buffer.byteLength(JSON.stringify(staged.payload)) > JOB_MAX_PAYLOAD_BYTES) throw new MigrationJobError("The normalized report is too large for the validation queue. Use the direct import review.", 413);
  const fileHash = createHash("sha256").update(input.bytes).digest("hex");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${access.organizationId + ":migration-jobs"}, 0))`;
    const duplicate = await tx.migrationImportJob.findUnique({ where: { organizationId_profileKey_fileHash_reportDate: { organizationId: access.organizationId, profileKey: input.profileKey, reportDate: staged.reportDate, fileHash } }, select: { ...jobSelect, createdByUserId: true, organizationId: true } });
    const restage = duplicate && (["EXPIRED", "CANCELLED"].includes(duplicate.status) || (duplicate.status === "FAILED" && !canRetryJob(duplicate, new Date())) || (duplicate.status === "READY" && input.revalidate === true));
    if (duplicate && !restage) return publicJob(duplicate);
    const pending = await tx.migrationImportJob.count({ where: { organizationId: access.organizationId, OR: [{ status: { in: ["QUEUED", "RUNNING"] } }, { status: "FAILED", failureCode: "TRANSIENT" }], stagedAt: { gt: expiredBefore(new Date()) } } });
    if (pending >= JOB_MAX_PENDING) throw new MigrationJobError("The company validation queue is full. Finish or cancel an existing job first.", 409);
    if (duplicate) {
      // Preserve idempotency for an existing job; explicit re-upload for a new
      // review creates another validation cycle on the same durable job.
      if (restage) {
        const now = new Date();
        const changed = await tx.migrationImportJob.updateMany({ where: { id: duplicate.id, organizationId: access.organizationId, status: duplicate.status, updatedAt: duplicate.updatedAt }, data: { status: "QUEUED", payload: json(staged.payload), summary: Prisma.DbNull, failureCode: null, attempts: 0, leaseToken: null, leaseUntil: null, createdByUserId: access.actor.id, stagedAt: now, finishedAt: null } });
        if (changed.count) await audit(tx, duplicate, "MIGRATION_JOB_RESTAGED", "Original source explicitly re-uploaded for another validation cycle", { previousStatus: duplicate.status, previousSummary: duplicate.summary, previousFinishedAt: duplicate.finishedAt?.toISOString() ?? null }, access.actor.id);
        const reopened = await tx.migrationImportJob.findUniqueOrThrow({ where: { id: duplicate.id }, select: jobSelect });
        return publicJob(reopened);
      }
      return publicJob(duplicate);
    }
    const job = await tx.migrationImportJob.create({ data: { organizationId: access.organizationId, profileKey: input.profileKey, createdByUserId: access.actor.id, fileName, fileHash, reportDate: staged.reportDate, payload: json(staged.payload) } });
    await audit(tx, job, "MIGRATION_JOB_QUEUED", "Report staged for background validation; no records applied", { profileKey: input.profileKey, reportDate: staged.reportDate, fileHash });
    return publicJob(job);
  });
}

export async function changeMigrationJob(actor: AuthenticatedUser | null, id: string, action: "retry" | "cancel") {
  const scope = await migrationJobScope(actor);
  if (!id || id.length > 100) throw new MigrationJobError("Job not found.", 404);
  return prisma.$transaction(async tx => {
    const job = await tx.migrationImportJob.findFirst({ where: { ...scoped(scope), id }, select: { ...jobSelect, organizationId: true, createdByUserId: true } });
    if (!job) throw new MigrationJobError("Job not found.", 404);
    const now = new Date();
    const allowed = action === "retry" ? canRetryJob(job, now) : publicJob(job, now).canCancel;
    if (!allowed) throw new MigrationJobError("This job cannot be changed in its current state. Refresh the monitor.", 409);
    const updated = await tx.migrationImportJob.updateMany({ where: { id, ...scoped(scope), status: job.status, updatedAt: job.updatedAt }, data: action === "retry" ? { status: "QUEUED", failureCode: null, finishedAt: null, leaseToken: null, leaseUntil: null } : { status: "CANCELLED", payload: Prisma.DbNull, leaseToken: null, leaseUntil: null, finishedAt: now, failureCode: null } });
    if (!updated.count) throw new MigrationJobError("The job changed. Refresh and try again.", 409);
    await audit(tx, job, action === "retry" ? "MIGRATION_JOB_RETRIED" : "MIGRATION_JOB_CANCELLED", action === "retry" ? "Manager requested recoverable validation retry" : "Manager cancelled staging and cleared staged data", { attempts: job.attempts, previousStatus: job.status }, actor!.id);
    return publicJob(await tx.migrationImportJob.findUniqueOrThrow({ where: { id }, select: jobSelect }));
  });
}

/** Sweep terminal/expired leases with a CAS update. The audit and purge are atomic. */
async function sweepJobs(scope?: JobScope, now = new Date()) {
  const filters: Prisma.MigrationImportJobWhereInput = {
    ...(scope ? scoped(scope) : {}),
    OR: [{ status: { in: ["QUEUED", "RUNNING", "FAILED"] }, payload: { not: Prisma.DbNull }, stagedAt: { lte: expiredBefore(now) } }, { status: "RUNNING", attempts: { gte: JOB_MAX_ATTEMPTS }, leaseUntil: { lte: now } }]
  };
  const rows = await prisma.migrationImportJob.findMany({ where: filters, orderBy: { createdAt: "asc" }, take: 100, select: { id: true, organizationId: true, createdByUserId: true, status: true, updatedAt: true, stagedAt: true } });
  let swept = 0;
  for (const job of rows) await prisma.$transaction(async tx => {
    const timedOut = job.stagedAt <= expiredBefore(now);
    const changed = await tx.migrationImportJob.updateMany({ where: { ...filters, id: job.id, updatedAt: job.updatedAt }, data: { status: timedOut ? "EXPIRED" : "FAILED", payload: Prisma.DbNull, failureCode: timedOut ? "EXPIRED" : "ATTEMPTS_EXHAUSTED", leaseToken: null, leaseUntil: null, finishedAt: now } });
    if (changed.count) {
      await audit(tx, job, timedOut ? "MIGRATION_JOB_EXPIRED" : "MIGRATION_JOB_FAILED", "Staging retention or maximum validation attempts reached; payload removed", { previousStatus: job.status }); swept++;
    }
  });
  return swept;
}

async function claimJob(scope?: JobScope) {
  const now = new Date();
  return prisma.$transaction(async tx => {
    const eligibility: Prisma.MigrationImportJobWhereInput = {
      ...(scope ? scoped(scope) : {}), profileKey: { in: scope?.profiles ?? [...JOB_PROFILES] }, stagedAt: { gt: expiredBefore(now) }, attempts: { lt: JOB_MAX_ATTEMPTS }, payload: { not: Prisma.DbNull }, OR: [{ status: "QUEUED" }, { status: "RUNNING", leaseUntil: { lte: now } }]
    };
    const candidate = await tx.migrationImportJob.findFirst({ where: eligibility, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, organizationId: true, createdByUserId: true, status: true, updatedAt: true } });
    if (!candidate) return null;
    const leaseToken = randomUUID();
    const claimed = await tx.migrationImportJob.updateMany({ where: { ...eligibility, id: candidate.id, updatedAt: candidate.updatedAt }, data: { status: "RUNNING", attempts: { increment: 1 }, leaseToken, leaseUntil: new Date(now.getTime() + JOB_LEASE_MS), failureCode: null } });
    if (!claimed.count) return null;
    const job = await tx.migrationImportJob.findUniqueOrThrow({ where: { id: candidate.id } });
    await audit(tx, candidate, "MIGRATION_JOB_STARTED", "Worker acquired fenced validation lease", { attempts: job.attempts, recoveredLease: candidate.status === "RUNNING" });
    return job;
  });
}

async function loadCurrentActor(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { userRoles: { include: { role: { include: { roleDuties: { include: { duty: true } } } } } }, userDuties: { include: { duty: true } } } });
  return user ? toAuthenticatedUser(user) : null;
}

async function validateJob(job: MigrationImportJob): Promise<JobSummary> {
  const actor = await loadCurrentActor(job.createdByUserId);
  const access = await accessProfile(actor, job.profileKey as JobProfile);
  if (access.organizationId !== job.organizationId) throw new MigrationJobError("Company assignment changed.", 403);
  const payload = job.payload as StagePayload | null;
  if (!payload || payload.profileKey !== job.profileKey) throw new MigrationJobError("Staged data is incomplete.", 400);
  if (payload.profileKey === "CRM_DIRECTORY") {
    const existing = await prisma.customer.findMany({ where: { organizationId: job.organizationId }, select: { displayName: true, phoneNumber: true, email: true, contactPoints: { select: { type: true, normalizedValue: true } } } });
    return directorySummary(classifyDirectory(payload.customers, existing));
  }
  const accounts = await prisma.collectionAccount.findMany({ where: { organizationId: job.organizationId }, select: { id: true, dealNumber: true, contractDate: true, stockNumberRaw: true, buyerNameRaw: true, vin: true, vehicle: { select: { vin: true } }, archivedAt: true, closedStatus: true, missingFromImportAt: true } });
  return supplementalSummary(matchSupplemental(expandIdentityRows(payload.rows), accounts));
}

async function finishJob(job: MigrationImportJob, summary: JobSummary | null, failureCode: string | null) {
  return prisma.$transaction(async tx => {
    const now = new Date();
    const retryable = failureCode === "TRANSIENT" && job.attempts < JOB_MAX_ATTEMPTS;
    const code = failureCode === "TRANSIENT" && !retryable ? "ATTEMPTS_EXHAUSTED" : failureCode;
    const changed = await tx.migrationImportJob.updateMany({ where: { id: job.id, organizationId: job.organizationId, status: "RUNNING", leaseToken: job.leaseToken, leaseUntil: { gt: now }, stagedAt: { gt: expiredBefore(now) } }, data: { status: summary ? "READY" : "FAILED", summary: summary ? json(summary) : Prisma.DbNull, failureCode: code, ...(!retryable ? { payload: Prisma.DbNull } : {}), leaseToken: null, leaseUntil: null, finishedAt: now } });
    if (!changed.count) return false; // Stale worker cannot write over a newer lease, cancellation or expiry.
    await audit(tx, job, summary ? "MIGRATION_JOB_READY" : "MIGRATION_JOB_FAILED", summary ? "Background validation completed; original file must still be previewed and confirmed" : "Validation did not complete", { attempts: job.attempts, ...(summary ? { summary } : { failureCode: code, retryable }) });
    return true;
  });
}

/** Internal worker entry point; no session secrets or customer/financial writes. */
export async function runMigrationWorker(options: { limit?: number; actor?: AuthenticatedUser | null } = {}) {
  // With an interactive caller, restrict all claims and sweeps to their own
  // company and domain permissions. A CLI worker rechecks each original owner.
  const scope = "actor" in options ? await migrationJobScope(options.actor ?? null) : undefined;
  const swept = await sweepJobs(scope);
  const limit = Math.max(1, Math.min(20, Math.trunc(options.limit ?? 1) || 1));
  let ready = 0, failed = 0, fenced = 0;
  for (let i = 0; i < limit; i++) {
    const job = await claimJob(scope);
    if (!job) break;
    let summary: JobSummary | null = null, code: string | null = null;
    try { summary = await validateJob(job); }
    catch (error) { code = error instanceof MigrationJobError ? ([401, 403, 404].includes(error.status) ? "ACCESS_CHANGED" : "INVALID_STAGING") : "TRANSIENT"; }
    // Re-check owner permission immediately before finishing a successful result.
    if (summary) {
      try { if ((await accessProfile(await loadCurrentActor(job.createdByUserId), job.profileKey as JobProfile)).organizationId !== job.organizationId) throw new MigrationJobError("Company assignment changed.", 403); }
      catch (error) { summary = null; code = error instanceof MigrationJobError ? "ACCESS_CHANGED" : "TRANSIENT"; }
    }
    if (!await finishJob(job, summary, code)) fenced++;
    else if (summary) ready++;
    else failed++;
  }
  return { swept, ready, failed, fenced };
}
