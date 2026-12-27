import { describe, expect, it } from "vitest";
import { dispatchQueue, vendorQueue, receiptLabel, matchesWorkspaceSearch, projectWorkspaceIdentity, identitySearch, workspaceQuery, dispatchQueues, vendorQueues } from "@/server/tms-recon/production-workspace-domain";
import { repairReviewHref } from "@/lib/repair-workflow-review";

const job={status:"READY_FOR_REPAIR",repairOrder:{locationId:"site-a"},dispatches:[],_count:{dispatches:0}};
const work={status:"SCHEDULED",sentAt:null,returnedAt:null,plannedOutsideVendor:true,repairOrder:{closedAt:null}};
describe("Recon production queues",()=>{
  it("does not infer a valid assignment from conflicting or cross-location dispatch",()=>{
    expect(dispatchQueue(job)).toBe("ready");
    expect(dispatchQueue({...job,_count:{dispatches:1}})).toBe("waiting");
    expect(dispatchQueue({...job,dispatches:[{locationId:"site-b",status:"ACTIVE"}],_count:{dispatches:1}})).toBe("waiting");
    expect(dispatchQueue({...job,dispatches:[{locationId:"site-a",status:"STAGED"}],_count:{dispatches:1}})).toBe("assigned");
    expect(dispatchQueue({...job,status:"READY_FOR_QC"})).toBe("qc");
  });
  it("requires actual parts readiness and no execution blocker before showing waiting job as ready",()=>{
    expect(dispatchQueue({...job,status:"WAITING_PARTS",partsRequired:true})).toBe("waiting");
    const withParts={...job,status:"WAITING_PARTS",partsRequired:true,partDemands:[{partId:"p",status:"RESERVED",quantityRequired:1,quantityReserved:1}]};
    expect(dispatchQueue(withParts)).toBe("ready");
    expect(dispatchQueue({...withParts,executionBlockerReason:"Review required"})).toBe("waiting");
  });
  it("separates planned, estimate, approval, parts, return, and history without inferring arrival",()=>{
    expect(vendorQueue(work)).toBe("planned");
    expect(receiptLabel(work)).toBe("Vendor receipt not recorded");
    expect(vendorQueue({...work,status:"ESTIMATE_NEEDED"})).toBe("estimate");
    expect(vendorQueue({...work,status:"APPROVAL_NEEDED"})).toBe("approval");
    expect(vendorQueue({...work,status:"WAITING_PARTS"})).toBe("parts");
    expect(vendorQueue({...work,status:"AT_VENDOR"})).toBe("repair");
    const unverifiedRepair={...work,status:"AT_VENDOR"};
    expect(receiptLabel(unverifiedRepair)).toBe("Vendor receipt not recorded");
    expect(vendorQueue({...work,status:"RETURNED"})).toBe("return");
    expect(vendorQueue({...work,status:"COMPLETED"})).toBe("history");
    expect(vendorQueue({...work,repairOrder:{closedAt:new Date()} })).toBe("history");
  });
  it("normalizes queue, page, and location and searches actual identifiers",()=>{
    expect(workspaceQuery({queue:"repair",location:"unauthorized",page:"Infinity",q:["x","y"]},dispatchQueues,["site-a"])).toMatchObject({queue:"all",location:"",page:1,q:""});
    expect(workspaceQuery({queue:"repair",location:"site-a",page:"2",mine:"1"},vendorQueues,["site-a"])).toMatchObject({queue:"repair",location:"site-a",page:2,mine:true});
    expect(matchesWorkspaceSearch("toyota 019842",["Toyota","2T36CRAV7TC019842"])).toBe(true);
    expect(matchesWorkspaceSearch("toyota 007509",["Toyota","2T36CRAV7TC019842"])).toBe(false);
  });
  it("shows customer name and full vehicle identity only from the verified scoped repair association",()=>{
    const order={repairOrderNumber:"RO-1",origin:"CUSTOMER_REPAIR",locationId:"site-a",vehicleId:"v",customerId:"c",vehicle:{year:2026,make:"Toyota",model:"RAV4",vin:"2T36CRAV7TC019842",stockNumber:"019842",color:"Silver"},customer:{organizationId:"org",displayName:"Test Customer"},serviceVisit:{organizationId:"org",locationId:"site-a",vehicleId:"v",customerId:"c",origin:"CUSTOMER_REPAIR"},ownerUser:{name:"Advisor"}};
    const identity=projectWorkspaceIdentity(order,"org",true);
    expect(identity).toMatchObject({customerName:"Test Customer",vehicle:{vin:"2T36CRAV7TC019842",vinSuffix:"019842",color:"Silver"}});
    expect(identity).not.toHaveProperty("customer");
    expect(identity).not.toHaveProperty("serviceVisit");
    expect(matchesWorkspaceSearch("test silver rav4",identitySearch(identity))).toBe(true);
    expect(matchesWorkspaceSearch("2T36CRAV7TC019842",identitySearch(identity))).toBe(true);
    for(const mismatch of [
      {...order,origin:"INVENTORY_RECON"},
      {...order,customer:{...order.customer,organizationId:"other"}},
      {...order,serviceVisit:{...order.serviceVisit,organizationId:"other"}},
      {...order,serviceVisit:{...order.serviceVisit,customerId:"other"}},
      {...order,serviceVisit:{...order.serviceVisit,locationId:"site-b"}},
      {...order,serviceVisit:{...order.serviceVisit,vehicleId:"other"}},
      {...order,serviceVisit:{...order.serviceVisit,origin:"INVENTORY_RECON"}},
      {...order,customerId:null},
    ]) {
      const hidden=projectWorkspaceIdentity(mismatch,"org",true);
      expect(hidden.customerName).toBeNull();
      expect(matchesWorkspaceSearch("test customer",identitySearch(hidden))).toBe(false);
      expect(hidden).not.toHaveProperty("customer");
    }
    const restricted=projectWorkspaceIdentity({...order,vehicle:{...order.vehicle,stockNumber:order.vehicle.vin}},"org",false);
    expect(restricted.vehicle).toMatchObject({vin:null,vinSuffix:"019842",stockNumber:"019842"});
    expect(matchesWorkspaceSearch("2T36CRAV7TC019842",identitySearch(restricted))).toBe(false);
    expect(matchesWorkspaceSearch("019842",identitySearch(restricted))).toBe(true);
    const legacy=projectWorkspaceIdentity({...order,vehicle:{...order.vehicle,vin:null,color:"  "},customer:null},"org",true);
    expect(legacy).toMatchObject({customerName:null,vehicle:{vin:null,vinSuffix:null,color:null}});
  });
  it("keeps exact job and return queue context in governed links",()=>{
    const href=repairReviewHref("ro-id","repair",{repairJobId:"job-id",returnTo:"/recon-board/dispatch?queue=assigned&mine=1",returnLabel:"Shop Dispatch"});
    const params=new URL(href,"https://localhost").searchParams;
    expect(params.get("repairOrderId")).toBe("ro-id");
    expect(params.get("repairJobId")).toBe("job-id");
    expect(params.get("returnTo")).toBe("/recon-board/dispatch?queue=assigned&mine=1");
  });
});
