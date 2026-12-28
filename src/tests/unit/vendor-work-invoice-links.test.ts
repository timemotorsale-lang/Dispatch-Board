import {beforeEach,describe,expect,it,vi} from "vitest";
const {db}=vi.hoisted(()=>({db:{repairVendor:{findMany:vi.fn()},vendor:{findMany:vi.fn()},repairVendorWork:{count:vi.fn()},vendorBillingWorkReview:{findMany:vi.fn()},vendorWorkJob:{findMany:vi.fn()},vendorBillingLine:{findMany:vi.fn()}}}));
vi.mock("@/server/db/client",()=>({prisma:db}));
import {readVendorInvoiceLinks} from "@/server/tms-recon/vendor-work-details";
const identity={organizationId:"org",repairOrderId:"ro",locationId:"loc",vehicleId:"vehicle",workId:"trip",vendorName:"Body shop",vendorId:"repair-vendor",status:"WAITING_PARTS",approvalStatus:"APPROVED",sentAt:new Date(),returnedAt:null,plannedOutsideVendor:true,plannedPartsRequired:true};
const doc={id:"invoice",number:"INV-1",status:"POSTED",issueDate:new Date("2026-12-26T00:00:00Z"),dueDate:new Date("2027-01-26T00:00:00Z")};
beforeEach(()=>{
  vi.clearAllMocks();
  db.repairVendor.findMany.mockResolvedValue([{id:"repair-vendor"}]);db.vendor.findMany.mockResolvedValue([{id:"accounting-vendor"}]);db.repairVendorWork.count.mockResolvedValue(1);
  db.vendorBillingWorkReview.findMany.mockResolvedValue([{workJobId:"ticket",accepted:true}]);db.vendorWorkJob.findMany.mockResolvedValue([{id:"ticket",jobNumber:"JOB-1"}]);
  db.vendorBillingLine.findMany.mockResolvedValue([{amountCents:2500,workJobId:"ticket",document:doc},{amountCents:7500,workJobId:"ticket",document:doc}]);
});
describe("outside vendor invoice linkage",()=>{
  it("requires unambiguous vendor identity and trip, displays only matched line sums",async()=>{
    await expect(readVendorInvoiceLinks(identity)).resolves.toMatchObject({matchIssue:false,vendorProfileId:"accounting-vendor",records:[{number:"INV-1",matchedCents:10000,status:"POSTED",reviewed:true}]});
    expect(db.vendorBillingWorkReview.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{organizationId:"org",vendorId:"accounting-vendor",repairOrderId:"ro",vehicleId:"vehicle",identityBasis:"REGISTRY"}}));
    expect(db.vendorBillingLine.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{organizationId:"org",vendorId:"accounting-vendor",workJobId:{in:["ticket"]},document:{organizationId:"org",vendorId:"accounting-vendor",direction:"PAYABLE",kind:"INVOICE",status:{not:"VOID"}}}}));
  });
  it("does not disclose or guess when repair vendor names are ambiguous",async()=>{
    db.repairVendor.findMany.mockResolvedValueOnce([{id:"repair-vendor"},{id:"other"}]);
    await expect(readVendorInvoiceLinks(identity)).resolves.toMatchObject({matchIssue:true,vendorProfileId:null,records:[]});
    expect(db.vendorBillingWorkReview.findMany).not.toHaveBeenCalled();
  });
  it("does not attribute a bill when multiple trips use the vendor",async()=>{
    db.repairVendorWork.count.mockResolvedValueOnce(2);
    await expect(readVendorInvoiceLinks(identity)).resolves.toMatchObject({matchIssue:true,records:[]});
    expect(db.vendorBillingLine.findMany).not.toHaveBeenCalled();
  });
});
