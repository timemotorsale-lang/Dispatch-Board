import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>{
  const db={
    retailProductProvider:{findMany:vi.fn(),findFirst:vi.fn(),create:vi.fn(),updateMany:vi.fn()},
    retailProductCatalogEntry:{findMany:vi.fn(),findFirst:vi.fn(),create:vi.fn(),updateMany:vi.fn()},
    retailProductCase:{findMany:vi.fn(),findFirst:vi.fn(),create:vi.fn(),updateMany:vi.fn()},
    retailProductAuditEvent:{create:vi.fn()},dealDeskDraft:{findFirst:vi.fn(),findMany:vi.fn()}
  };
  return {db,tx:vi.fn(async(cb:(x:typeof db)=>unknown)=>cb(db)),access:vi.fn(),crm:vi.fn(),manage:vi.fn(),own:vi.fn(),shared:vi.fn()};
});
vi.mock("@/server/db/client",()=>({prisma:{$transaction:mocks.tx}}));
vi.mock("@/server/crm-next/access",()=>({resolveCrmNextAccess:mocks.crm}));
vi.mock("@/server/policies/access",()=>({canUseOwnDeals:mocks.own,isManager:mocks.manage}));
vi.mock("@/server/retail-dms/access",()=>({getRetailDmsAccess:mocks.access}));
vi.mock("@/server/retail-dms/shared-cash-terms",()=>({getRetailSharedCashDraftIds:mocks.shared}));
vi.mock("@/server/deal-continuity/identities",()=>({dealDocumentOrganization:()=>"doc-org"}));
import { readRetailProducts,saveRetailProducts } from "@/server/retail-dms/products-service";
import type { AuthenticatedUser } from "@/server/auth/store";
const actor={id:"u1"} as AuthenticatedUser, scope={userId:"u1",organizationId:"o1",locationId:"l1"};
const id="9a9b087f-f1ab-4daa-9737-7712e28ca110";
const provider={id,revision:0,name:"Approved Provider",category:"Protection",contact:"",reference:"Contract",status:"ACTIVE"};
const c={id,revision:0,dealId:"deal-1",kind:"INSTALLATION",name:"Install",reference:"request 42",notes:"Pending",status:"FOLLOW_UP"};
const deal={id:"deal-1",dealNumber:42,customerId:"b1",vehicleReference:"stock 101",status:"CLOSED",continuity:{customerId:"b1",vehicleId:"v1",inventoryUnit:{vehicleId:"v1"}}};
beforeEach(()=>{
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(scope);mocks.crm.mockReturnValue({allowed:true});mocks.manage.mockReturnValue(true);mocks.own.mockReturnValue(true);
  mocks.shared.mockResolvedValue([]);mocks.db.retailProductProvider.findFirst.mockResolvedValue(null);mocks.db.retailProductCatalogEntry.findFirst.mockResolvedValue(null);
  mocks.db.retailProductCase.findFirst.mockResolvedValue(null);mocks.db.dealDeskDraft.findFirst.mockResolvedValue(deal);
  mocks.db.retailProductProvider.findMany.mockResolvedValue([]);mocks.db.retailProductCatalogEntry.findMany.mockResolvedValue([]);
  mocks.db.retailProductCase.findMany.mockResolvedValue([]);mocks.db.dealDeskDraft.findMany.mockResolvedValue([deal]);
});
describe("retail products store operations",()=>{
  it("rejects master writes before opening a transaction for nonmanagers or disabled pilot",async()=>{
    mocks.manage.mockReturnValue(false);
    await expect(saveRetailProducts(actor,{action:"saveProvider",record:provider})).rejects.toMatchObject({status:403});
    expect(mocks.tx).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue(null);
    await expect(readRetailProducts(actor)).rejects.toMatchObject({status:403});
  });
  it("creates manager-owned provider and audit snapshot, and recognizes replay",async()=>{
    expect(await saveRetailProducts(actor,{action:"saveProvider",record:provider})).toEqual({ok:true});
    expect(mocks.db.retailProductProvider.create).toHaveBeenCalledWith({data:expect.objectContaining({organizationId:"o1",locationId:"l1",createdByUserId:"u1"})});
    expect(mocks.db.retailProductAuditEvent.create).toHaveBeenCalledWith({data:expect.objectContaining({organizationId:"o1",locationId:"l1",actorUserId:"u1",revision:1,snapshot:{before:null,after:{...provider,revision:1}}})});
    vi.clearAllMocks();
    mocks.db.retailProductProvider.findFirst.mockResolvedValue({...provider,revision:1});
    expect(await saveRetailProducts(actor,{action:"saveProvider",record:provider})).toEqual({ok:true});
    expect(mocks.db.retailProductProvider.create).not.toHaveBeenCalled();
    expect(mocks.db.retailProductAuditEvent.create).not.toHaveBeenCalled();
  });
  it("rejects cases for inaccessible or inconsistent deals, but permits staff historic owned deals",async()=>{
    mocks.manage.mockReturnValue(false);
    mocks.db.dealDeskDraft.findFirst.mockResolvedValue(null);
    await expect(saveRetailProducts(actor,{action:"saveCase",record:c})).rejects.toMatchObject({status:403});
    mocks.db.dealDeskDraft.findFirst.mockResolvedValue({...deal,customerId:"incorrect"});
    await expect(saveRetailProducts(actor,{action:"saveCase",record:c})).rejects.toMatchObject({status:403});
    expect(mocks.db.retailProductCase.create).not.toHaveBeenCalled();
    mocks.db.dealDeskDraft.findFirst.mockResolvedValue(deal);
    await expect(saveRetailProducts(actor,{action:"saveCase",record:c})).resolves.toEqual({ok:true});
    expect(mocks.db.dealDeskDraft.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({where:{AND:[expect.objectContaining({
      organizationId:"doc-org",ownerUserId:"u1",
      continuity:{is:{organizationId:"o1",inventoryUnit:{is:{organizationId:"o1",locationId:"l1"}}}}
    }),{id:"deal-1"}]}}));
  });
  it("hides staff cost and filters mismatched continuity, includes closed deals",async()=>{
    mocks.manage.mockReturnValue(false);
    mocks.db.retailProductCatalogEntry.findMany.mockResolvedValue([{id:"p",costCents:99,priceCents:100}]);
    mocks.db.dealDeskDraft.findMany.mockResolvedValue([deal,{...deal,id:"bad",customerId:"other"}]);
    mocks.db.retailProductCase.findMany.mockResolvedValue([{...c,deal},{...c,id:"bad",deal:{...deal,customerId:"other"}}]);
    const view=await readRetailProducts(actor,42);
    expect(view.products[0]).toMatchObject({costCents:null,priceCents:100});
    expect(view.canManage).toBe(false);
    expect(view.deals).toEqual([{id:"deal-1",dealNumber:42,status:"CLOSED",vehicleReference:"stock 101"}]);
    expect(view.cases).toEqual([{...c,dealNumber:42}]);
  });
});
