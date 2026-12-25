import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { prisma } from "@/server/db/client";
import { SUPPLEMENTAL_HEADERS } from "@/features/collections/import/supplemental";
import { chicagoToday } from "@/features/collections/domain/money-dates";
import { changeMigrationJob, enqueueMigrationJob, listMigrationJobs, runMigrationWorker } from "@/server/migration/import-jobs";
import { JOB_PAYLOAD_TTL_MS } from "@/server/migration/import-job-domain";
import { RUN_COLLECTIONS_DB, createCollectionsTestOrg } from "../collections-helpers";

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/server/auth/current-user", () => auth);
import { GET, POST } from "@/app/api/migration/jobs/route";

const input = (identifier = "42") => ({ profileKey: "SUPPLEMENTARY" as const, fileName: `Details ${chicagoToday()}.csv`, bytes: new TextEncoder().encode([SUPPLEMENTAL_HEADERS.join(","), [identifier, "2026-01-01", "ACTIVE", "Test", "Signer", "STK", "2020", "Example", "Auto", "", "PRIVATE-BALANCE", "", "", "", "", "", "PRIVATE-PHONE", "", "PRIVATE-STREET", ""].join(",")].join("\n")) });

describe.skipIf(!RUN_COLLECTIONS_DB)("isolated durable migration validation jobs", () => {
  it("deduplicates enqueue, fences concurrent worker claims, scopes the monitor, and never applies balances", async () => {
    const org = await createCollectionsTestOrg(), other = await createCollectionsTestOrg();
    const account = await prisma.collectionAccount.create({ data: { organizationId: org.organizationId, externalAccountId: "EXTERNAL", dealNumber: "42", contractDate: new Date("2026-01-01"), stockNumberRaw: "STK", buyerNameRaw: "Test Signer", amountDueCents: 12345, totalBalanceCents: 987654, daysPastDue: 50 } });
    const [job, duplicate] = await Promise.all([enqueueMigrationJob(org.owner, input()), enqueueMigrationJob(org.owner, input())]);
    expect(job.id).toBe(duplicate.id);
    expect(job).not.toHaveProperty("payload");
    expect(job).not.toHaveProperty("fileHash");
    const persisted = await prisma.migrationImportJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(JSON.stringify(persisted.payload)).not.toContain("PRIVATE-");
    expect(await listMigrationJobs(other.owner)).toMatchObject({ jobs: [] });
    await expect(changeMigrationJob(other.owner, job.id, "cancel")).rejects.toMatchObject({ status: 404 });
    expect(await runMigrationWorker({ actor: other.owner })).toMatchObject({ ready: 0, failed: 0 });
    const results = await Promise.all([runMigrationWorker({ actor: org.owner }), runMigrationWorker({ actor: org.owner })]);
    expect(results.reduce((total, result) => total + result.ready, 0)).toBe(1);
    expect(await listMigrationJobs(org.owner)).toMatchObject({ jobs: [{ id: job.id, status: "READY", attempts: 1, summary: { total: 1, matched: 1, historical: 0, review: 0 } }] });
    expect((await prisma.migrationImportJob.findUniqueOrThrow({ where: { id: job.id } })).payload).toBeNull();
    expect(await prisma.collectionAccount.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
    expect(await prisma.collectionsImportRun.count({ where: { organizationId: org.organizationId } })).toBe(0);
    expect(await prisma.customer.count({ where: { organizationId: org.organizationId } })).toBe(0);
    expect(await prisma.enterpriseAuditEvent.count({ where: { organizationId: org.organizationId, subjectId: job.id, eventType: "MIGRATION_JOB_READY" } })).toBe(1);
    // Completed summaries stay point-in-time until the manager explicitly
    // supplies the same source and requests new validation against current data.
    await prisma.collectionAccount.update({ where: { id: account.id }, data: { stockNumberRaw: "CHANGED" } });
    expect(await enqueueMigrationJob(org.owner, input())).toMatchObject({ id: job.id, status: "READY", summary: { matched: 1 } });
    expect(await enqueueMigrationJob(org.owner, { ...input(), revalidate: true })).toMatchObject({ id: job.id, status: "QUEUED", summary: null });
    expect(await runMigrationWorker({ actor: org.owner })).toMatchObject({ ready: 1 });
    expect(await listMigrationJobs(org.owner)).toMatchObject({ jobs: [{ status: "READY", summary: { matched: 0, review: 1 } }] });
    auth.getCurrentUser.mockResolvedValue(org.owner);
    const page = await GET(); expect(page.status).toBe(200); expect(page.headers.get("cache-control")).toBe("no-store"); expect(JSON.stringify(await page.json())).not.toContain("payload");
    const request = new Request("http://localhost/api/migration/jobs", { method: "POST", headers: { "content-type": "application/json", origin: "https://external.example", host: "localhost" }, body: JSON.stringify({ action: "process" }) });
    expect((await POST(request)).status).toBe(403);
  }, 30000);

  it("recovers lost leases, clears abandoned payloads, and permits only bounded explicit retries", async () => {
    const org = await createCollectionsTestOrg();
    const job = await enqueueMigrationJob(org.owner, input());
    // Model a worker process exiting after acquisition, before it can finish.
    await prisma.migrationImportJob.update({ where: { id: job.id }, data: { status: "RUNNING", leaseToken: "abandoned", leaseUntil: new Date(Date.now() - 1000), attempts: 1 } });
    expect(await runMigrationWorker({ actor: org.owner })).toMatchObject({ ready: 1 });
    expect(await prisma.migrationImportJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "READY", attempts: 2, payload: null, leaseToken: null });

    const retry = await enqueueMigrationJob(org.owner, input("43"));
    await prisma.migrationImportJob.update({ where: { id: retry.id }, data: { status: "FAILED", failureCode: "TRANSIENT", attempts: 1 } });
    expect(await changeMigrationJob(org.owner, retry.id, "retry")).toMatchObject({ status: "QUEUED", attempts: 1 });
    expect(await runMigrationWorker({ actor: org.owner })).toMatchObject({ ready: 1 });
    await expect(changeMigrationJob(org.owner, retry.id, "retry")).rejects.toMatchObject({ status: 409 });

    const expired = await enqueueMigrationJob(org.owner, input("44"));
    await prisma.migrationImportJob.update({ where: { id: expired.id }, data: { stagedAt: new Date(Date.now() - JOB_PAYLOAD_TTL_MS - 1000) } });
    expect(await runMigrationWorker({ actor: org.owner })).toMatchObject({ swept: 1, ready: 0 });
    expect(await prisma.migrationImportJob.findUniqueOrThrow({ where: { id: expired.id } })).toMatchObject({ status: "EXPIRED", payload: null });
    const restaged = await enqueueMigrationJob(org.owner, input("44"));
    expect(restaged).toMatchObject({ id: expired.id, status: "QUEUED", attempts: 0, createdAt: expired.createdAt });
    expect(await changeMigrationJob(org.owner, expired.id, "cancel")).toMatchObject({ status: "CANCELLED" });
    expect(await prisma.migrationImportJob.findUniqueOrThrow({ where: { id: expired.id } })).toMatchObject({ payload: null });

    const exhausted = await enqueueMigrationJob(org.owner, input("45"));
    await prisma.migrationImportJob.update({ where: { id: exhausted.id }, data: { status: "RUNNING", attempts: 3, leaseToken: "abandoned", leaseUntil: new Date(Date.now() - 1000) } });
    expect(await runMigrationWorker({ actor: org.owner })).toMatchObject({ swept: 1 });
    expect(await prisma.migrationImportJob.findUniqueOrThrow({ where: { id: exhausted.id } })).toMatchObject({ status: "FAILED", failureCode: "ATTEMPTS_EXHAUSTED", payload: null });
    await expect(changeMigrationJob(org.owner, exhausted.id, "retry")).rejects.toMatchObject({ status: 409 });
  }, 30000);

  it("rechecks current submitter permission when the background worker starts", async () => {
    const org = await createCollectionsTestOrg();
    const job = await enqueueMigrationJob(org.owner, input());
    await prisma.user.update({ where: { id: org.owner.id }, data: { isActive: false } });
    // CLI execution has no authenticated web session; permission comes from the live submitter.
    expect(await runMigrationWorker({ limit: 10 })).toMatchObject({ failed: 1 });
    expect(await prisma.migrationImportJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "FAILED", failureCode: "ACCESS_CHANGED", payload: null });
  }, 30000);

  it("processes a CRM directory through the normal upload route without creating or changing customers", async () => {
    vi.stubEnv("CRM_NEXT", "DOGFOOD");
    try {
      const org = await createCollectionsTestOrg();
      const w = new ExcelJS.Workbook(), s = w.addWorksheet("All Customers");
      const [year, month, day] = chicagoToday().split("-");
      s.getCell("A1").value = "All Customers"; s.getCell("A6").value = `Run Date: ${month}/${day}/${year}`;
      s.getCell("A8").value = "Synthetic Customer"; s.getCell("D8").value = "Sales Rep"; s.getCell("F8").value = "Inquiry Type"; s.getCell("H8").value = "Created";
      s.getCell("A9").value = "known@example.test"; s.getCell("F9").value = "Status"; s.getCell("A10").value = "H: C: (612) 555-0101"; s.getCell("D10").value = "Source";
      s.getCell("J12").value = "Work Phone"; s.getCell("H13").value = "Visit Date";
      const customer = await prisma.customer.create({ data: { organizationId: org.organizationId, customerNumber: "TEST-1", displayName: "Synthetic Customer", email: "known@example.test" } });
      const form = new FormData(); form.set("profileKey", "CRM_DIRECTORY"); form.set("file", new File([new Uint8Array(await w.xlsx.writeBuffer())], "All Customers.xlsx"));
      auth.getCurrentUser.mockResolvedValue(org.owner);
      const response = await POST(new Request("http://localhost/api/migration/jobs", { method: "POST", body: form }));
      expect(response.status).toBe(202);
      const job = await response.json(); expect(job).toMatchObject({ status: "QUEUED", profileKey: "CRM_DIRECTORY" });
      expect(await runMigrationWorker({ actor: org.owner })).toMatchObject({ ready: 1 });
      expect(await listMigrationJobs(org.owner)).toMatchObject({ jobs: [{ id: job.id, status: "READY", summary: { total: 1, new: 0, existing: 1, review: 0 } }] });
      expect(await prisma.customer.findUniqueOrThrow({ where: { id: customer.id } })).toEqual(customer);
      expect(await prisma.customer.count({ where: { organizationId: org.organizationId } })).toBe(1);
      expect(await prisma.enterpriseAuditEvent.count({ where: { organizationId: org.organizationId, eventType: "CRM_CUSTOMER_DIRECTORY_IMPORTED" } })).toBe(0);
    } finally { vi.unstubAllEnvs(); }
  }, 30000);
});
