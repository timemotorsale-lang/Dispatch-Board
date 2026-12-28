import { beforeEach,describe,expect,it,vi } from "vitest";
const m=vi.hoisted(()=>({
  orders:vi.fn(), locations:vi.fn(), consents:vi.fn(), purchases:vi.fn(), required:vi.fn(), scope:vi.fn(),
  cap:vi.fn(), constrained:vi.fn(), estimate:vi.fn(), route:vi.fn(), claims:vi.fn(),
}));
vi.mock("@/server/db/client",()=>({prisma:{location:{findMany:m.locations},repairOrder:{findMany:m.orders},enterpriseCommandLedger:{findMany:m.consents},partPurchaseOrder:{findMany:m.purchases}}}));
vi.mock("@/server/auth/navigation",()=>({isRoutePermittedForUser:m.route}));
vi.mock("@/server/claims-workspace/service",()=>({canWorkInsuranceClaims:m.claims}));
vi.mock("@/server/service-close-parts/repository",()=>({createServiceClosePartsRepository:()=>({purchaseApprovalRequired:m.required})}));
vi.mock("@/server/enterprise-command/vehicle-capabilities",()=>({evaluateVehicleCapability:m.cap}));
vi.mock("@/server/tms-recon/read-service",()=>({getTmsReconReadScope:m.scope,hasConstrainedReconGrant:m.constrained,canViewReconEstimate:m.estimate}));
import {readReconAuthorizations} from "@/server/tms-recon/authorization-service";
import type {AuthenticatedUser} from "@/server/auth/store";
const actor={id:"advisor"} as AuthenticatedUser;
const order={
  id:"ro",origin:"CUSTOMER_REPAIR",repairOrderNumber:"RO-123",locationId:"site",vehicleId:"v",customerId:"c",stage:"AUTHORIZATION",
  openedAt:new Date("2026-12-25"),customer:{organizationId:"org",displayName:"Customer Name"},
  serviceVisit:{organizationId:"org",locationId:"site",vehicleId:"v",customerId:"c",origin:"CUSTOMER_REPAIR",sourceSnapshot:{diagnosticAuthorizationRequired:true},concernSummary:"Test concern"},
  vehicle:{year:2026,make:"Toyota",model:"RAV4",vin:"2T36CRAV7TC019842",stockNumber:"2T36CRAV7TC019842",color:"Gray"},ownerUser:{id:"advisor",name:"Advisor"},location:{name:"Main"},
  shopReconLifecycle:null,
  estimateVersions:[{id:"estimate",version:2,status:"PRESENTED",presentedAt:new Date("2026-12-25"),expiresAt:new Date("2030-01-01"),totalCents:60000,authorizations:[]}],
  vendorWorks:[{id:"vendor",vendorName:"Body shop",status:"SUPPLEMENT_NEEDED",approvalStatus:"APPROVED",estimateAmountCents:4000,supplementalAmountCents:1000,updatedAt:new Date("2026-12-25")}],
};
describe("authorization data scoping and routing",()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    m.scope.mockResolvedValue({user:actor,grants:[],organizationId:"org",locationIds:["site"],hasFullRepairScope:false});
    m.locations.mockResolvedValue([{id:"site",name:"Main"}]);m.orders.mockResolvedValue([order]);m.consents.mockResolvedValue([]);
    m.cap.mockReturnValue({allowed:false});m.constrained.mockReturnValue(false);m.estimate.mockReturnValue(false);
    m.route.mockReturnValue(true);m.claims.mockReturnValue(true);m.required.mockResolvedValue(true);m.purchases.mockResolvedValue([]);
  });
  it("queries only permitted repair locations, masks VIN and amounts, and withholds org-wide tools",async()=>{
    const result=await readReconAuthorizations(actor,{location:"unauthorized",mine:"1"});
    expect(m.orders).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({organizationId:"org",closedAt:null,locationId:{in:["site"]}})}));
    expect(result.rows.map(r=>r.kind).sort()).toEqual(["customer","diagnostic","vendor"]);
    expect(result.rows.every(r=>r.order.vehicle.vin===null&&r.order.vehicle.stockNumber==="019842"&&r.amount===null)).toBe(true);
    expect(result.rows.every(r=>r.order.customerName==="Customer Name")).toBe(true);
    expect(result.rows.every(r=>!("serviceVisit" in r.order))).toBe(true);
    expect(result.showClaims).toBe(false);expect(result.showParts).toBe(false);expect(m.purchases).not.toHaveBeenCalled();
    const authorization=result.rows.find(r=>r.kind==="customer")!;
    expect(new URL(authorization.href!,"http://localhost").searchParams.get("repairOrderId")).toBe("ro");
    expect(new URL(authorization.href!,"http://localhost").searchParams.get("step")).toBe("authorization");
    expect(result.rows.find(r=>r.kind==="vendor")?.href).toContain("work=vendor");
  });
  it("only includes current draft purchases linked to the same location under existing purchase approval policy",async()=>{
    m.scope.mockResolvedValue({user:actor,grants:[],organizationId:"org",locationIds:["site"],hasFullRepairScope:true});
    m.cap.mockReturnValue({allowed:true});m.estimate.mockReturnValue(true);
    m.purchases.mockResolvedValue([{id:"good",purchaseOrderNumber:"PO-1",locationId:"site",createdAt:new Date(),requisition:{demand:{repairOrderId:"ro"}}},{id:"bad",purchaseOrderNumber:"PO-2",locationId:"other",createdAt:new Date(),requisition:{demand:{repairOrderId:"ro"}}}]);
    const result=await readReconAuthorizations(actor,{});
    expect(result.showParts).toBe(true);expect(result.showClaims).toBe(true);
    expect(m.purchases).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({locationId:{in:["site"]},status:"DRAFT"})}));
    const purchases=result.rows.filter(r=>r.kind==="parts");
    expect(purchases.map(r=>r.id)).toEqual(["purchase-good"]);
    expect(purchases[0].href).toContain("repairOrderId=ro");
    expect(result.rows.find(r=>r.kind==="customer")?.amount).toBe(60000);
    m.required.mockResolvedValue(false);m.purchases.mockClear();
    expect((await readReconAuthorizations(actor,{})).rows.some(r=>r.kind==="parts")).toBe(false);
    expect(m.purchases).not.toHaveBeenCalled();
  });
  it("searches closed orders only on demand and excludes historical decisions from live queues",async()=>{
    const empty=await readReconAuthorizations(actor,{queue:"history"});
    expect(empty.rows).toEqual([]);expect(m.orders).not.toHaveBeenCalled();
    const history={...order,closedAt:new Date("2026-12-26"),stage:"CLOSED",estimateVersions:[
      {...order.estimateVersions[0],lineItems:[{key:"labor"},{key:"part"}],authorizations:[
        {id:"dec-2",repairOrderId:"ro",disposition:"PARTIAL",decidedAt:new Date("2026-12-26"),authorizedLineKeys:["labor"],decisionActorType:"CUSTOMER"},
        {id:"bad",repairOrderId:"other",disposition:"ACCEPTED",decidedAt:new Date("2026-12-26"),authorizedLineKeys:["labor","part"]}]},
      {...order.estimateVersions[0],version:1,status:"SUPERSEDED",lineItems:[{key:"labor"}],authorizations:[
        {id:"dec-1",repairOrderId:"ro",disposition:"DECLINED",decidedAt:new Date("2026-12-25"),authorizedLineKeys:[],decisionActorType:"CUSTOMER"}]}]};
    m.orders.mockResolvedValue([history]);
    const result=await readReconAuthorizations(actor,{queue:"history",q:"RO-123"});
    expect(m.orders).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({organizationId:"org",locationId:{in:["site"]},AND:expect.any(Array)})}));
    expect(m.orders.mock.calls.at(-1)?.[0].select.estimateVersions.take).toBeUndefined();
    const estimates=result.rows.filter(row=>row.kind==="customer");
    expect(estimates.map(row=>row.id)).toEqual(["historical-estimate-dec-1","historical-estimate-dec-2"]);
    expect(estimates.every(row=>row.historical&&!row.pending&&!row.amountVisible&&row.amount===null&&!row.href)).toBe(true);
    expect(estimates[1].scopeSummary).toEqual({approved:1,notApproved:1});
    expect(m.purchases).not.toHaveBeenCalled();
    // Even if a returned candidate has a masked VIN, exact search cannot reveal it.
    expect((await readReconAuthorizations(actor,{queue:"history",q:order.vehicle.vin})).rows).toEqual([]);
    m.cap.mockReturnValue({allowed:true});m.estimate.mockReturnValue(true);
    const full=await readReconAuthorizations(actor,{queue:"history",q:order.vehicle.vin});
    const approved=full.rows.find(row=>row.id==="historical-estimate-dec-2")!;
    expect(approved.amount).toBe(60000);expect(approved.href).toContain("tool=history");
    m.constrained.mockImplementation((_grants,capability)=>capability==="REPAIR_ORDER_VIEW");
    expect((await readReconAuthorizations(actor,{queue:"history",q:"RO-123"})).rows.find(r=>r.kind==="customer")?.href).toBeNull();
  });
  it("does not treat mismatched service visit relations or consent locations as authoritative",async()=>{
    m.orders.mockResolvedValue([order,{...order,id:"mismatch",serviceVisit:{...order.serviceVisit,locationId:"another"}},{...order,id:"wrong-customer",serviceVisit:{...order.serviceVisit,customerId:"different"}},{...order,id:"wrong-org",customer:{...order.customer,organizationId:"other"}}]);
    m.consents.mockResolvedValue([{subjectId:"ro",locationId:"another",resultSnapshot:{consentReference:"r",diagnosticFeeCents:0,concernSummary:"Test concern"},createdAt:new Date()}]);
    const result=await readReconAuthorizations(actor,{});
    expect(result.rows.every(r=>r.order.id==="ro")).toBe(true);
    expect(result.rows.find(r=>r.kind==="diagnostic")?.pending).toBe(true);
  });
});
