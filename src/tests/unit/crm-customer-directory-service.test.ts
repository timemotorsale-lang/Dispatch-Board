import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUser } from "@/server/auth/store";

const m = vi.hoisted(() => ({
  access: vi.fn(), capability: vi.fn(), intake: vi.fn(), grants: vi.fn(), assignments: vi.fn(), parse: vi.fn(),
  tx: { $executeRaw: vi.fn(), customer: { findMany: vi.fn(), createMany: vi.fn() }, customerContactPoint: { createMany: vi.fn() }, enterpriseAuditEvent: { findFirst: vi.fn(), createMany: vi.fn(), create: vi.fn() } }
}));
vi.mock("@/server/crm-next/access", () => ({ resolveCrmNextAccess: m.access }));
vi.mock("@/server/policies/unified-crm-access", () => ({ evaluateUnifiedCrmCapability: m.capability }));
vi.mock("@/server/enterprise-command/repository", () => ({ createEnterpriseCommandRepository: () => ({ listCapabilityGrants: m.grants }) }));
vi.mock("@/server/enterprise-command/vehicle-capabilities", () => ({ evaluateVehicleCapability: m.intake }));
vi.mock("@/server/db/client", () => ({ prisma: { userLocationAccess: { findMany: m.assignments }, $transaction: (fn: (tx: typeof m.tx) => unknown) => fn(m.tx) } }));
vi.mock("@/server/crm-next/customer-directory-import-parser", async importOriginal => ({ ...await importOriginal<typeof import("@/server/crm-next/customer-directory-import-parser")>(), parseCustomerDirectory: m.parse }));
import { importCustomerDirectory } from "@/server/crm-next/customer-directory-import";

const actor = { id: "manager" } as AuthenticatedUser;
const input = { fileName: "All Customers.xlsx", bytes: new Uint8Array([1,2,3]), sessionKey: "synthetic-session" };
const source = { row: 8, name: "Test Customer", phone: "+16125550100", homePhone: "+16515550100", email: "synthetic@example.test" };

describe("CRM directory import command", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.access.mockReturnValue({ allowed: true, workspace: "MANAGEMENT", mode: "DOGFOOD" });
    m.capability.mockReturnValue({ allowed: true });
    m.intake.mockReturnValue({ allowed: true });
    m.grants.mockResolvedValue([]);
    m.assignments.mockResolvedValue([{location:{id:"location",organizationId:"org"}}]);
    m.parse.mockResolvedValue({reportDate:"12/21/2026",customers:[source]});
    m.tx.customer.findMany.mockResolvedValue([]);
    m.tx.enterpriseAuditEvent.findFirst.mockResolvedValue(null);
  });
  it("requires manager, active CRM, one organization, and customer creation rights before parsing", async () => {
    await expect(importCustomerDirectory(null,input)).rejects.toMatchObject({status:401});
    m.access.mockReturnValueOnce({allowed:true,workspace:"SALES",mode:"DOGFOOD"});
    await expect(importCustomerDirectory(actor,input)).rejects.toMatchObject({status:403});
    m.access.mockReturnValueOnce({allowed:true,workspace:"MANAGEMENT",mode:"REVIEW"});
    await expect(importCustomerDirectory(actor,input)).rejects.toMatchObject({status:403});
    m.assignments.mockResolvedValueOnce([{location:{id:"a",organizationId:"a"}},{location:{id:"b",organizationId:"b"}}]);
    await expect(importCustomerDirectory(actor,input)).rejects.toMatchObject({status:403});
    m.intake.mockReturnValueOnce({allowed:false});
    await expect(importCustomerDirectory(actor,input)).rejects.toMatchObject({status:403});
    expect(m.parse).not.toHaveBeenCalled();
  });
  it("previews without writes, saves only new customers and contact points with unknown consent, then reopens saved batch", async () => {
    const preview = await importCustomerDirectory(actor,input);
    expect(preview).toMatchObject({status:"PREVIEW",summary:{total:1,new:1,existing:0,review:0}});
    expect(m.tx.customer.createMany).not.toHaveBeenCalled();
    expect(m.tx.customer.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{organizationId:"org"}}));
    const saved = await importCustomerDirectory(actor,{...input,confirmToken:preview.token!});
    expect(saved.status).toBe("COMMITTED");
    expect(m.tx.customer.createMany).toHaveBeenCalledWith({data:[expect.objectContaining({organizationId:"org",displayName:source.name,phoneNumber:source.phone,email:source.email,sourceCode:"CUSTOMER_DIRECTORY_IMPORT"})]});
    expect(m.tx.customerContactPoint.createMany.mock.calls[0][0].data).toHaveLength(3);
    expect(m.tx.customerContactPoint.createMany.mock.calls[0][0].data.every((p: {consentStatus:string})=>p.consentStatus==="UNKNOWN")).toBe(true);
    expect(m.tx.enterpriseAuditEvent.create).toHaveBeenCalledOnce();
    m.tx.enterpriseAuditEvent.findFirst.mockResolvedValue({newValue:saved.summary});
    expect(await importCustomerDirectory(actor,input)).toMatchObject({status:"COMMITTED",summary:saved.summary});
    expect(m.tx.customer.createMany).toHaveBeenCalledOnce();
  });
  it("rejects stale preview when a competing customer was added and leaves existing data untouched", async () => {
    const preview = await importCustomerDirectory(actor,input);
    m.tx.customer.findMany.mockResolvedValue([{displayName:source.name,phoneNumber:source.phone,email:null,contactPoints:[]}]);
    await expect(importCustomerDirectory(actor,{...input,confirmToken:preview.token!})).rejects.toMatchObject({status:409});
    expect(m.tx.customer.createMany).not.toHaveBeenCalled();
    expect(m.tx.enterpriseAuditEvent.create).not.toHaveBeenCalled();
  });
  it("does not accept a confirmation from another session", async () => {
    const preview = await importCustomerDirectory(actor,input);
    await expect(importCustomerDirectory(actor,{...input,sessionKey:"other-session",confirmToken:preview.token!})).rejects.toMatchObject({status:409});
    expect(m.tx.customer.createMany).not.toHaveBeenCalled();
  });
});
