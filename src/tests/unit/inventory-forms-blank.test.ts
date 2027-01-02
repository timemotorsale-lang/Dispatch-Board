import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { AuthenticatedUser } from "@/server/auth/store";
import { INVENTORY_FORMS } from "@/lib/inventory-forms-catalog";
import { renderBlankInventoryFormsPdf } from "@/lib/inventory-forms-pdf";
const db = vi.hoisted(() => ({
  vehicleCapabilityGrant: { findMany: vi.fn() },
  vehicleOperationsFeatureFlag: { findMany: vi.fn() },
  // The service must never access vehicle/cycle or archive records.
  inventoryUnit: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
  documentLibraryAuditEvent: { create: vi.fn() },
}));
const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: db }));
vi.mock("@/server/auth/current-user", () => auth);
import { generateBlankInventoryForms, parseBlankFormsRequest, readBlankInventoryFormsAccess } from "@/server/inventory-forms/blank-service";
import { POST } from "@/app/api/vehicles/forms/blank/route";

const manager: AuthenticatedUser = { id:"manager", name:"Review Manager", email:"manager@example.test", isActive:true, roles:["General Manager"], duties:{ all:[], roleDefaults:[], direct:[] } };
const staff = {...manager, id:"staff", roles:["Mechanic"]};
const flags = ["VEHICLE_OPERATIONS_MASTER", "ENTERPRISE_COMMANDS"].map(code => ({code, mode:"ON", locationId:null, allowedUserIds:[], rolloutPercent:100, targetAt:null}));
const grant = (capability:string, effect:"DENY"|"ALLOW", locationId:string|null=null, constraints:unknown={}) => ({capability, effect, locationId, constraints, validFrom:new Date(0), validTo:null});
const ids = ["intake-summary", "receiving-report"];
beforeEach(()=>{
  vi.clearAllMocks();
  db.vehicleCapabilityGrant.findMany.mockResolvedValue([]);
  db.vehicleOperationsFeatureFlag.findMany.mockResolvedValue(flags);
  auth.getCurrentUser.mockResolvedValue(manager);
});
describe("unbound native inventory PDF preview",()=>{
  it("renders ordered blank native forms without reading or writing vehicle or archive data",async()=>{
    const pdf=await PDFDocument.load(await generateBlankInventoryForms(manager,{ids}));
    expect(pdf.getTitle()).toBe("TMS Blank Form Preview");
    expect(pdf.getPageCount()).toBe(2);
    expect(pdf.getForm().getFields()).toHaveLength(0);
    expect(db.inventoryUnit.findMany).not.toHaveBeenCalled();
    expect(db.inventoryUnit.findFirst).not.toHaveBeenCalled();
    expect(db.inventoryUnit.create).not.toHaveBeenCalled();
    expect(db.documentLibraryAuditEvent.create).not.toHaveBeenCalled();
  });
  it("generates every eligible template in both blank formats and keeps named fields editable",async()=>{
    for(const f of INVENTORY_FORMS.filter(item=>item.status==="ready")){
      for(const fillable of [false,true]){
        const doc=await PDFDocument.load(await renderBlankInventoryFormsPdf([f],{fillable}));
        expect(doc.getPageCount(),f.id).toBeGreaterThan(0);
        expect(doc.getTitle(),f.id).toBe("TMS Blank Form Preview");
        if(fillable)for(const fld of f.fields) expect(doc.getForm().getTextField(f.id+"__"+fld.key).getText(),f.id+" "+fld.key).toBeUndefined();
      }
    }
  },120000);
  it("adds editable blank identity without any vehicle values",async()=>{
    const doc=await PDFDocument.load(await generateBlankInventoryForms(manager,{ids:["intake-summary","inventory-bill-sale"],fillable:true}));
    const field=doc.getForm().getTextField("intake-summary__blank_vehicle");
    expect(field.getText()).toBeUndefined();
    expect(doc.getForm().getTextField("inventory-bill-sale__vin").getText()).toBeUndefined();
    field.setText("Manual review");
    const reopened=await PDFDocument.load(await doc.save());
    expect(reopened.getForm().getTextField("intake-summary__blank_vehicle").getText()).toBe("Manual review");
  });
  it("rejects non-native and duplicate selections, data injection, and save actions",()=>{
    for(const value of [
      {ids:[]},{ids:[ids[0],ids[0]]},{ids:["no-such-form"]},{ids:["mn-title-registration"]},
      {ids:["vehicle-inspection"]},{ids:["kbb-trade"]},{ids,vehicleId:"test"},{ids,inputs:{}},{ids,action:"save"},{ids,fillable:"true"},
    ]) expect(()=>parseBlankFormsRequest(value)).toThrow();
    for(const source of INVENTORY_FORMS.filter(f=>f.sourceUrl)) expect(()=>parseBlankFormsRequest({ids:[source.id]}),source.id).toThrow();
  });
  it("requires active authentication and shared output capabilities",async()=>{
    await expect(generateBlankInventoryForms(null,{ids})).rejects.toMatchObject({status:401});
    await expect(generateBlankInventoryForms({...manager,isActive:false},{ids})).rejects.toMatchObject({status:401});
    await expect(generateBlankInventoryForms(staff,{ids})).rejects.toMatchObject({status:403});
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([grant("VEHICLE_OUTPUT_CREATE","ALLOW","store")]);
    await expect(generateBlankInventoryForms(staff,{ids})).rejects.toMatchObject({status:403});
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([grant("VEHICLE_OUTPUT_CREATE","ALLOW",null,{ownResourcesOnly:true})]);
    await expect(generateBlankInventoryForms(staff,{ids})).rejects.toMatchObject({status:403});
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([grant("VEHICLE_OUTPUT_CREATE","DENY")]);
    await expect(generateBlankInventoryForms(manager,{ids})).rejects.toMatchObject({status:403});
  });
  it("enforces restricted and cost capabilities and flag pauses on blank previews",async()=>{
    const restricted = {ids:["consignment-acquisition-review"]};
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([grant("VEHICLE_OUTPUT_RESTRICTED","DENY")]);
    expect((await readBlankInventoryFormsAccess(manager)).unavailable[restricted.ids[0]]).toMatch(/Restricted/);
    await expect(generateBlankInventoryForms(manager,restricted)).rejects.toMatchObject({status:403});
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([grant("INVENTORY_COST_VIEW","DENY",null,{fieldAllowlist:["cost"]})]);
    await expect(generateBlankInventoryForms(manager,restricted)).rejects.toMatchObject({status:403});
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([]);
    await expect(generateBlankInventoryForms(manager,restricted)).resolves.toBeInstanceOf(Uint8Array);
    db.vehicleOperationsFeatureFlag.findMany.mockResolvedValue([]);
    await expect(generateBlankInventoryForms(manager,{ids})).rejects.toMatchObject({status:403});
  });
});
describe("blank preview API",()=>{
  const makeRequest=(value:unknown,options:HeadersInit={})=>new Request("http://localhost/api/vehicles/forms/blank",{method:"POST",headers:options,body:JSON.stringify(value)});
  it("returns an inline private PDF without a save fingerprint",async()=>{
    const res=await POST(makeRequest({ids}));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^inline/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-inventory-forms-fingerprint")).toBeNull();
    expect((await PDFDocument.load(await res.arrayBuffer())).getPageCount()).toBe(2);
  });
  it("fails safely for unauthorized, forged or malformed requests",async()=>{
    expect((await POST(makeRequest({ids},{"sec-fetch-site":"cross-site"}))).status).toBe(403);
    expect((await POST(makeRequest({ids},{origin:"https://other.example.test"}))).status).toBe(403);
    expect((await POST(makeRequest({ids,extra:"x".repeat(20001)}))).status).toBe(413);
    expect((await POST(new Request("http://localhost/api/vehicles/forms/blank",{method:"POST",body:"{"}))).status).toBe(400);
    auth.getCurrentUser.mockResolvedValueOnce(null);
    expect((await POST(makeRequest({ids}))).status).toBe(401);
  });
});
