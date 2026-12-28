import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
const mocks=vi.hoisted(()=>({db:{$queryRaw:vi.fn(),location:{findMany:vi.fn()},repairVendorWork:{findFirst:vi.fn()},repairVendor:{findMany:vi.fn()},vendor:{findMany:vi.fn()},vendorRecordLink:{findMany:vi.fn(),findFirst:vi.fn(),create:vi.fn()},vendorWorkJob:{findUnique:vi.fn(),create:vi.fn()},vendorBillingWorkReview:{findFirst:vi.fn()}},scope:vi.fn(),capability:vi.fn(),constrained:vi.fn()}));
vi.mock("@/server/db/client",()=>({prisma:mocks.db}));
vi.mock("@/server/tms-recon/read-service",()=>({hasConstrainedReconGrant:mocks.constrained}));
vi.mock("@/server/repair-order/read-access",()=>({assertRepairReadEntry:mocks.scope,readableRepairLocations:(_user:unknown,_grants:unknown,locations:{id:string}[])=>locations.map(l=>l.id)}));
vi.mock("@/server/enterprise-command/repository",()=>({createEnterpriseCommandRepository:()=>({})}));
vi.mock("@/server/auth/navigation",()=>({isRoutePermittedForUser:()=>true}));
vi.mock("@/server/policies/access",()=>({isManager:()=>true}));
vi.mock("@/server/enterprise-command/vehicle-capabilities",()=>({evaluateVehicleCapability:mocks.capability}));
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { checkReconAcceptance, linkedReconContext, linkReconDraft, prepareReconDraft, reconTicketPrefix, validateReconDraftEdit } from "@/server/vendors/recon-invoice-handoff";
import { vendorPurchaseHref } from "@/lib/accounting-console/purchases";
import type { AuthenticatedUser } from "@/server/auth/store";
const org=INITIAL_ORGANIZATION.id,actor={id:"staff",isActive:true} as AuthenticatedUser,db=mocks.db as unknown as Prisma.TransactionClient;
const now=new Date(),order={id:"ro",repairOrderNumber:"RO-1",organizationId:org,locationId:"loc",location:{organizationId:org},vehicleId:"vehicle",customerId:null,origin:"INVENTORY_RECON",vehicle:{organizationId:org,vin:"VIN-1",vehicleNumber:"VEH-1"},serviceVisit:{organizationId:org,locationId:"loc",vehicleId:"vehicle",customerId:null,origin:"INVENTORY_RECON"}};
const work={id:"visit",version:3,repairOrder:order,status:"COMPLETED",vendorId:"repair-vendor",vendorName:"Body shop",scope:"Actual body work",sentAt:now,returnedAt:now,approvalStatus:"APPROVED",approvedAmountCents:12000};
const ticket={id:"ticket",jobNumber:reconTicketPrefix+work.id,vendorId:"vendor",status:"INVOICED",vehicleReference:"VIN-1"};
const raw={reconWorkId:"visit",workVersion:3,number:"IN-100",amount:"110",tax:"0",sourceReference:"Original bill 100",lines:[{description:"Body work",amount:"110",workJobId:"wrong-ticket"}]};
beforeEach(()=>{vi.resetAllMocks();mocks.db.repairVendorWork.findFirst.mockResolvedValue(work);mocks.db.repairVendor.findMany.mockResolvedValue([{id:"repair-vendor"}]);mocks.db.vendor.findMany.mockResolvedValue([{id:"vendor",status:"ACTIVE"}]);mocks.db.vendorRecordLink.findMany.mockResolvedValue([]);mocks.db.vendorWorkJob.findUnique.mockResolvedValue(null);mocks.db.vendorWorkJob.create.mockResolvedValue(ticket);mocks.db.location.findMany.mockResolvedValue([{id:"loc"}]);mocks.scope.mockResolvedValue({organizationId:org,locationIds:["loc"],user:actor,grants:[]});mocks.capability.mockReturnValue({allowed:true});});
describe("contextual vendor invoice handoff",()=>{
  it("prepares an actual draft with exact, durable work linkage without accepting or pricing a work ticket from estimates",async()=>{
    const result=await prepareReconDraft(db,actor,"vendor",raw);
    expect(result).toMatchObject({workId:"visit",workJobId:"ticket",values:{direction:"PAYABLE",unmatchedReason:"",lines:[{description:"Body work",amount:"110.00",workJobId:"ticket",purchaseItem:"repair",purchaseAccount:"5100"}]}});
    expect(mocks.db.vendorWorkJob.create).toHaveBeenCalledWith({data:expect.objectContaining({jobNumber:reconTicketPrefix+"visit",vehicleReference:"VIN-1"})});
    expect(mocks.db.vendorWorkJob.create.mock.calls[0][0].data).not.toHaveProperty("amount");
    expect(mocks.db.vendorRecordLink.create).toHaveBeenCalledWith({data:expect.objectContaining({recordId:"ticket",relationshipType:"RECON_WORK_TICKET:visit"})});
    await linkReconDraft(db,{vendorId:"vendor",actorId:actor.id,workId:"visit",documentId:"bill",orderNumber:"RO-1"});
    expect(mocks.db.vendorRecordLink.create).toHaveBeenLastCalledWith({data:expect.objectContaining({recordId:"bill",relationshipType:"RECON_WORK_INVOICE:visit"})});
  });
  it("fails closed for stale version, missing custody, wrong vendor or location, older reviewed ticket and ambiguous registry",async()=>{
    await expect(prepareReconDraft(db,actor,"vendor",{...raw,workVersion:2})).rejects.toThrow(/changed/);
    mocks.db.repairVendorWork.findFirst.mockResolvedValueOnce({...work,sentAt:null});await expect(prepareReconDraft(db,actor,"vendor",raw)).rejects.toThrow(/receipt/);
    await expect(prepareReconDraft(db,actor,"other",raw)).rejects.toMatchObject({status:403});
    mocks.db.location.findMany.mockResolvedValueOnce([{id:"other"}]);await expect(prepareReconDraft(db,actor,"vendor",raw)).rejects.toMatchObject({status:403});
    mocks.db.vendorBillingWorkReview.findFirst.mockResolvedValueOnce({id:"legacy"});await expect(prepareReconDraft(db,actor,"vendor",raw)).rejects.toThrow(/prior accounting/);
    mocks.db.vendor.findMany.mockResolvedValueOnce([{id:"vendor"},{id:"ambiguous"}]);await expect(prepareReconDraft(db,actor,"vendor",raw)).rejects.toMatchObject({status:403});
    expect(mocks.db.vendorWorkJob.create).not.toHaveBeenCalled();
  });
  it("reuses the same exact ticket and does not let edits substitute an unrelated ticket",async()=>{
    mocks.db.vendorRecordLink.findMany.mockResolvedValue([{recordId:"ticket"}]);mocks.db.vendorWorkJob.findUnique.mockResolvedValue(ticket);
    await expect(prepareReconDraft(db,actor,"vendor",raw)).resolves.toMatchObject({workJobId:"ticket"});expect(mocks.db.vendorWorkJob.create).not.toHaveBeenCalled();
    await expect(validateReconDraftEdit(db,"vendor","RECON_WORK_INVOICE:visit",raw)).rejects.toThrow(/exact Recon vendor/);
    await expect(validateReconDraftEdit(db,"vendor","RECON_WORK_INVOICE:visit",{lines:[{description:"Repair",amount:"110",workJobId:"ticket"}]})).resolves.toBeUndefined();
  });
  it("blocks posting on missing return/QC, missing approval, overbilling, or a changed ticket identity",async()=>{
    expect(()=>checkReconAcceptance(work,12000,true)).not.toThrow();expect(()=>checkReconAcceptance({...work,status:"WAITING_PARTS"},12000,true)).toThrow(/return\/QC/);expect(()=>checkReconAcceptance({...work,approvalStatus:"PENDING"},12000,true)).toThrow(/approved amount/);expect(()=>checkReconAcceptance(work,12001,true)).toThrow(/approved amount/);
    expect(()=>checkReconAcceptance({...work,status:"WAITING_PARTS"},12000,false)).not.toThrow();
    mocks.db.vendorRecordLink.findFirst.mockResolvedValue({id:"link"});await expect(linkedReconContext(db,"vendor",ticket)).resolves.toMatchObject({order:{id:"ro"}});await expect(linkedReconContext(db,"vendor",{...ticket,vehicleReference:"OTHER"})).rejects.toThrow(/identity/);mocks.db.location.findMany.mockResolvedValueOnce([{id:"other"}]);await expect(linkedReconContext(db,"vendor",ticket,actor)).rejects.toMatchObject({status:403});
  });
  it("opens canonical draft approval and retains the return visit",()=>{expect(vendorPurchaseHref("vendor","post","bill","visit")).toBe("/customers/vendors/vendor/billing?purchaseAction=post&billId=bill&reconWorkId=visit#vendor-billing");});
});
