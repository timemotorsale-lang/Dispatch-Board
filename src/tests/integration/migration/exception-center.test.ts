import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { prisma } from "@/server/db/client";
import { importCustomerDirectory } from "@/server/crm-next/customer-directory-import";
import { listMigrationExceptions, resolveMigrationException, synchronizeMigrationExceptions, restoreHistoricalDirectoryExceptions } from "@/server/migration/exception-center";
import { RUN_COLLECTIONS_DB, createCollectionsTestOrg } from "../collections-helpers";

async function workbook(name: string, phone: string, email: string, extra = false) {
  const w = new ExcelJS.Workbook(); const s = w.addWorksheet("All Customers");
  s.getCell("A1").value = "All Customers"; s.getCell("A6").value = "Run Date: 12/21/2026";
  s.getCell("A8").value = name; s.getCell("D8").value = "Sales Rep"; s.getCell("F8").value = "Inquiry Type"; s.getCell("H8").value = "Created";
  s.getCell("A9").value = email; s.getCell("F9").value = "Status"; s.getCell("A10").value = `H:  C: ${phone}`; s.getCell("D10").value = "Source"; s.getCell("J12").value = "Work Phone"; s.getCell("H13").value = "Visit Date";
  if (extra) {
    s.getCell("A15").value = "Additional Fixture"; s.getCell("D15").value = "Sales Rep"; s.getCell("F15").value = "Inquiry Type"; s.getCell("H15").value = "Created";
    s.getCell("A16").value = "additional@example.test"; s.getCell("F16").value = "Status"; s.getCell("A17").value = "H:  C: +16125550199"; s.getCell("D17").value = "Source"; s.getCell("J19").value = "Work Phone"; s.getCell("H20").value = "Visit Date";
  }
  return { fileName:"All Customers.xlsx", bytes: new Uint8Array(await w.xlsx.writeBuffer()), sessionKey:"synthetic-session" };
}

describe.skipIf(!RUN_COLLECTIONS_DB)("migration exception workflow", () => {
  it("persists a skipped row in the same CRM receipt, rejects unauthorized or stale review, and records a verified duplicate without creating or merging customers", async () => {
    vi.stubEnv("CRM_NEXT", "DOGFOOD");
    try {
      const org = await createCollectionsTestOrg();
      const foreign = await createCollectionsTestOrg();
      const name = "Fixture Existing Customer";
      const phone = "+16125550109";
      const email = "fixture@example.test";
      const customer = await prisma.customer.create({ data: { organizationId: org.organizationId, customerNumber: "CUS-EX-" + org.suffix, displayName: name, phoneNumber: phone, email } });
      const input = await workbook(name, phone, email);
      const preview = await importCustomerDirectory(org.owner, input);
      expect(preview.summary).toMatchObject({ existing: 1, new: 0 });
      expect(await prisma.migrationException.count({ where: { organizationId: org.organizationId } })).toBe(0);
      await importCustomerDirectory(org.owner, { ...input, confirmToken: preview.token! });
      expect((await importCustomerDirectory(org.owner, input)).status).toBe("COMMITTED");
      expect(await prisma.migrationException.count({ where: { organizationId: org.organizationId } })).toBe(1);
      const row = (await listMigrationExceptions(org.owner, { q: "fixture" })).rows[0];
      expect(row).toMatchObject({ sourceType: "CRM", sourceRow: 8, kind: "POSSIBLE_DUPLICATE", status: "OPEN" });
      expect(row.candidates[0]).toMatchObject({ id: customer.id, suggested: true });
      expect((await listMigrationExceptions(foreign.owner, {})).total).toBe(0);
      const resolution = { id: row.id, version: row.version, action: "VERIFIED_DUPLICATE", confirmed: true, customerId: customer.id, reason: "Compared against verified customer account record", evidenceKey: row.evidenceKey };
      await expect(resolveMigrationException(foreign.owner, resolution)).rejects.toMatchObject({ status: 404 });
      await expect(resolveMigrationException(org.owner, { ...resolution, confirmed: false })).rejects.toMatchObject({ status: 400 });
      await expect(resolveMigrationException(org.owner, { ...resolution, evidenceKey: "a".repeat(64) })).rejects.toMatchObject({ status: 409 });
      expect(await synchronizeMigrationExceptions(org.owner)).toMatchObject({ created: 0, recovered: 0 });
      expect(await resolveMigrationException(org.owner, resolution)).toMatchObject({ status: "RESOLVED" });
      await expect(resolveMigrationException(org.owner, resolution)).rejects.toMatchObject({ status: 409 });
      expect(await prisma.migrationException.findUnique({ where: { id: row.id } })).toMatchObject({ status: "RESOLVED", version: 2, resolvedByUserId: org.owner.id });
      expect(await prisma.enterpriseAuditEvent.count({ where: { organizationId: org.organizationId, subjectId: row.id, eventType: "MIGRATION_EXCEPTION_REVIEWED" } })).toBe(1);
      expect(await prisma.customer.count({ where: { organizationId: org.organizationId } })).toBe(1);
      expect(await prisma.collectionAccount.count({ where: { organizationId: org.organizationId } })).toBe(0);
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);
  it("records review and reopens exceptions with audit history; CRM scope is separate from Collections", async () => {
    vi.stubEnv("CRM_NEXT", "DOGFOOD");
    try {
      const org = await createCollectionsTestOrg();
      const r = await prisma.migrationException.create({data:{organizationId:org.organizationId,sourceType:"CRM",sourceId:"legacy",kind:"HISTORICAL_CRM_BATCH",message:"Historical source",evidence:{}}});
      const reviewed = await resolveMigrationException(org.owner,{id:r.id,version:r.version,action:"RETAIN_EXCLUDED",reason:"Historical rows require original report evidence"});
      expect(reviewed).toMatchObject({status:"REVIEWED"});
      expect(await resolveMigrationException(org.owner,{id:r.id,version:r.version+1,action:"REOPEN",reason:"Original source report is now available"})).toMatchObject({status:"OPEN"});
      expect(await prisma.enterpriseAuditEvent.count({where:{organizationId:org.organizationId,subjectId:r.id}})).toBe(2);
      vi.stubEnv("CRM_NEXT", "OFF");
      expect((await listMigrationExceptions(org.owner,{})).total).toBe(0);
      await expect(resolveMigrationException(org.owner,{id:r.id,version:r.version+2,action:"RETAIN_EXCLUDED",reason:"Attempt from Collections only workspace"})).rejects.toMatchObject({status:404});
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);
  it("restores historical skipped rows only from exact workbook plus original creation audit, without replay", async () => {
    vi.stubEnv("CRM_NEXT", "DOGFOOD");
    try {
      const org = await createCollectionsTestOrg();
      const name = "Existing Historical Fixture", phone = "+16125550129", email = "existing@example.test";
      await prisma.customer.create({data:{organizationId:org.organizationId,customerNumber:"HIST-" + org.suffix,displayName:name,phoneNumber:phone,email}});
      const input = await workbook(name, phone, email, true);
      const preview = await importCustomerDirectory(org.owner,input);
      expect(preview.summary).toMatchObject({new:1,existing:1});
      await importCustomerDirectory(org.owner,{...input,confirmToken:preview.token!});
      // Simulate the prior architecture's receipt, which retained creation audit but not skipped rows.
      await prisma.migrationException.deleteMany({where:{organizationId:org.organizationId}});
      expect(await synchronizeMigrationExceptions(org.owner)).toMatchObject({created:1});
      const aggregate = (await listMigrationExceptions(org.owner,{})).rows[0];
      expect(aggregate.kind).toBe("HISTORICAL_CRM_BATCH");
      const receiptId = aggregate.sourceId;
      await expect(restoreHistoricalDirectoryExceptions(org.owner,{...input,receiptId,bytes:new Uint8Array([1,2])})).rejects.toMatchObject({status:409});
      expect(await restoreHistoricalDirectoryExceptions(org.owner,{...input,receiptId})).toMatchObject({restored:1});
      expect(await restoreHistoricalDirectoryExceptions(org.owner,{...input,receiptId})).toMatchObject({restored:0,alreadyPresent:1});
      expect(await prisma.customer.count({where:{organizationId:org.organizationId}})).toBe(2);
      expect(await prisma.migrationException.findUnique({where:{id:aggregate.id}})).toMatchObject({status:"RESOLVED",resolution:"DETAILS_RESTORED"});
      expect((await listMigrationExceptions(org.owner,{})).rows[0]).toMatchObject({sourceRow:8,kind:"IDENTITY_REVIEW"});
    } finally { vi.unstubAllEnvs(); }
  }, 60_000);
});
