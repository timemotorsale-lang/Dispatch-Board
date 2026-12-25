import { NextResponse } from "next/server";
import { getCurrentUser } from "@/server/auth/current-user";
import { requireSameOrigin, readJsonBody } from "@/features/collections/server/http";
import { CollectionsError } from "@/features/collections/config/permissions";
import { JOB_PROFILES, MigrationJobError, type JobProfile } from "@/server/migration/import-job-domain";
import { changeMigrationJob, enqueueMigrationJob, listMigrationJobs, migrationJobScope, runMigrationWorker } from "@/server/migration/import-jobs";

const headers = { "cache-control": "no-store" };
const response = (value: unknown, status = 200) => NextResponse.json(value, { status, headers });
function failure(error: unknown) {
  if (error instanceof MigrationJobError || error instanceof CollectionsError) return response({ error: error.message }, error.status);
  return response({ error: "The migration queue is temporarily unavailable. Refresh before retrying." }, 503);
}

async function boundedForm(request: Request) {
  const max = 11 * 1024 * 1024;
  if (Number(request.headers.get("content-length")) > max) throw new MigrationJobError("The file exceeds 10 MB.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new MigrationJobError("Choose a source file.");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new MigrationJobError("The file exceeds 10 MB.", 413); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
  return new Request(request.url, { method: "POST", headers: { "content-type": request.headers.get("content-type") ?? "" }, body }).formData().catch(() => { throw new MigrationJobError("Invalid file upload."); });
}

export async function GET() {
  try { return response(await listMigrationJobs(await getCurrentUser())); }
  catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const actor = await getCurrentUser();
    await migrationJobScope(actor);
    if (request.headers.get("content-type")?.includes("application/json")) {
      const body = await readJsonBody(request, 4096);
      if (body.action === "process") return response(await runMigrationWorker({ actor, limit: 1 }));
      if ((body.action === "retry" || body.action === "cancel") && typeof body.id === "string") return response(await changeMigrationJob(actor, body.id, body.action));
      throw new MigrationJobError("Invalid queue action.");
    }
    const form = await boundedForm(request);
    const file = form.get("file"), profileKey = form.get("profileKey"), asOfDate = form.get("asOfDate");
    if (!(file instanceof File) || typeof profileKey !== "string" || !JOB_PROFILES.includes(profileKey as JobProfile)) throw new MigrationJobError("Choose a supported profile and source file.");
    if (file.size > 10 * 1024 * 1024) throw new MigrationJobError("The file exceeds 10 MB.", 413);
    return response(await enqueueMigrationJob(actor, { profileKey: profileKey as JobProfile, fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer()), asOfDate: typeof asOfDate === "string" ? asOfDate || null : null, revalidate: form.get("revalidate") === "on" }), 202);
  } catch (error) { return failure(error); }
}
