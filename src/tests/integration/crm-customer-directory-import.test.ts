import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { prisma } from "@/server/db/client";
import { importCustomerDirectory } from "@/server/crm-next/customer-directory-import";
import { RUN_COLLECTIONS_DB, createCollectionsTestOrg } from "./collections-helpers";

describe.skipIf(!RUN_COLLECTIONS_DB)("isolated CRM customer directory import", () => {
  it("confirms new CRM identities atomically, never touches Collections, and reopens identical files in scope", async () => {
    vi.stubEnv("CRM_NEXT", "DOGFOOD");
    try {
      const org = await createCollectionsTestOrg();
      const other = await createCollectionsTestOrg();
      const w = new ExcelJS.Workbook(); const s = w.addWorksheet("All Customers");
      s.getCell("A1").value = "All Customers"; s.getCell("A6").value = "Run Date: 12/21/2026";
      s.getCell("A8").value = `Synthetic ${org.suffix}`; s.getCell("D8").value = "Sales Rep"; s.getCell("F8").value = "Inquiry Type"; s.getCell("H8").value = "Created";
      s.getCell("A9").value = `${org.suffix}@example.test`; s.getCell("F9").value = "Status"; s.getCell("A10").value = "H:  C: (612) 555-0101"; s.getCell("D10").value = "Source"; s.getCell("J12").value = "Work Phone"; s.getCell("H13").value = "Visit Date";
      const input = { fileName:"All Customers.xlsx", bytes: new Uint8Array(await w.xlsx.writeBuffer()), sessionKey:"synthetic-session" };
      const preview = await importCustomerDirectory(org.owner,input);
      expect(preview).toMatchObject({status:"PREVIEW", summary:{total:1,new:1,existing:0,review:0}});
      expect(await prisma.customer.count({where:{organizationId:org.organizationId}})).toBe(0);
      await expect(importCustomerDirectory(other.owner,{...input,confirmToken:preview.token!})).rejects.toMatchObject({status:409});
      await expect(importCustomerDirectory(org.owner,{...input,confirmToken:"0".repeat(64)})).rejects.toMatchObject({status:409});
      const result = await importCustomerDirectory(org.owner,{...input,confirmToken:preview.token!});
      expect(result.status).toBe("COMMITTED");
      expect(await prisma.customer.count({where:{organizationId:org.organizationId}})).toBe(1);
      expect(await prisma.customerContactPoint.count({where:{customer:{organizationId:org.organizationId},consentStatus:"UNKNOWN"}})).toBe(2);
      expect(await prisma.collectionAccount.count({where:{organizationId:org.organizationId}})).toBe(0);
      expect(await prisma.collectionsImportRun.count({where:{organizationId:org.organizationId}})).toBe(0);
      expect(await importCustomerDirectory(org.owner,input)).toMatchObject({status:"COMMITTED",summary:result.summary});
      expect(await prisma.customer.count({where:{organizationId:org.organizationId}})).toBe(1);
      expect(await prisma.customer.count({where:{organizationId:other.organizationId}})).toBe(0);
      expect(await prisma.enterpriseAuditEvent.count({where:{organizationId:org.organizationId,eventType:"CRM_CUSTOMER_DIRECTORY_IMPORTED"}})).toBe(1);
    } finally { vi.unstubAllEnvs(); }
  }, 30000);
  it("imports a portable CSV through the same canonical CRM workflow, skipping conflicts and preserving consent", async () => {
    vi.stubEnv("CRM_NEXT", "DOGFOOD");
    try {
      const org = await createCollectionsTestOrg();
      const header = "Customer Name,Phone,Email,Report Date\n";
      const initial = { fileName: "contacts.csv", bytes: new TextEncoder().encode(header + "Existing Person,6125550100,existing@example.test,2020-01-01"), sessionKey: "synthetic-session" };
      const first = await importCustomerDirectory(org.owner, initial);
      await importCustomerDirectory(org.owner, { ...initial, confirmToken: first.token! });
      const extra = { ...initial, bytes: new TextEncoder().encode(header + "Different Name,6125550100,,2020-01-01\nNew Person,6125550101,new@example.test,2020-01-01\nNo Contacts,,,2020-01-01") };
      const second = await importCustomerDirectory(org.owner, extra);
      expect(second).toMatchObject({ status: "PREVIEW", summary: { total: 3, new: 1, existing: 1, review: 1 } });
      const saved = await importCustomerDirectory(org.owner, { ...extra, confirmToken: second.token! });
      expect(saved).toMatchObject({ status: "COMMITTED", summary: second.summary });
      expect(await importCustomerDirectory(org.owner, extra)).toMatchObject({ status: "COMMITTED", summary: second.summary });
      expect(await prisma.customer.count({ where: { organizationId: org.organizationId } })).toBe(2);
      expect(await prisma.customerContactPoint.count({ where: { customer: { organizationId: org.organizationId }, consentStatus: "UNKNOWN" } })).toBe(4);
      expect(await prisma.collectionAccount.count({ where: { organizationId: org.organizationId } })).toBe(0);
      expect(await prisma.enterpriseAuditEvent.count({ where: { organizationId: org.organizationId, eventType: "CRM_CUSTOMER_DIRECTORY_IMPORTED" } })).toBe(2);
    } finally { vi.unstubAllEnvs(); }
  }, 30000);
});
