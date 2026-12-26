import { describe, expect, it } from "vitest";
import { SHOP_RECON_STAGES } from "@/server/shop-recon/foundation";
import { columnForStage, projectReconBoard, staffedMinutes, type ReconSource } from "@/server/tms-recon/projection";
const now = new Date("2026-12-23T20:00:00Z");
const start = new Date("2026-12-22T17:00:00Z");
function row(id="one",patch:Partial<ReconSource>={}):ReconSource {
  return {id,vehicleId:"same-vehicle",repairOrderNumber:"RO-"+id,origin:"INVENTORY_RECON",stage:"INTAKE",operatingState:"ACTIVE",stateReason:null,stageStartedAt:start,openedAt:start,closedAt:null,targetAt:new Date("2026-12-24T20:00:00Z"),nextAction:"staff-only instruction",locationId:"store-one",ownerUser:{id:"staff",name:"Confidential staff"},location:{name:"Confidential location"},vehicle:{year:2020,make:"Honda",model:"Pilot",stockNumber:null,vin:"0123456789ABCDEF1"},serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:null},inspectionVersions:[],diagnosisVersions:[],estimateVersions:[],releaseAuthorization:null,deliveryReadinessEvaluations:[],repairJobs:[],partDemands:[],vendorWorks:[],inventoryUnit:null,closureEvents:[],shopReconLifecycle:null,...patch};
}
function lifecycle(stage:NonNullable<ReconSource["shopReconLifecycle"]>["stage"],patch:Partial<NonNullable<ReconSource["shopReconLifecycle"]>>={}): NonNullable<ReconSource["shopReconLifecycle"]> {
 return {stage,stageStartedAt:start,targetAt:new Date("2026-12-24T20:00:00Z"),operatingState:"ACTIVE",nextAction:"staff-only",zoneCode:"DEMO",blockerCodes:[],events:[],...patch};
}
describe("TMS Recon read-only board projection",()=>{
  it("maps all canonical stages to exactly one board column without inventing cosmetic or detail states",()=>{
    expect(SHOP_RECON_STAGES.map(stage=>columnForStage(stage.code))).toEqual(["CHECK_IN","CHECK_IN","CHECK_IN","CHECK_IN","CHECK_IN","CHECK_IN","CHECK_IN","APPROVAL","APPROVAL","REPAIR","REPAIR","REPAIR","REPAIR","QC_PHOTOS","DONE","DONE"]);
  });
  it("counts every scoped order, retaining multiple ROs for one vehicle across bounded pages",()=>{
    const rows=Array.from({length:220},(_,i)=>row(String(i),{origin:i%2===0?"CUSTOMER_REPAIR":"INVENTORY_RECON"}));
    const first=projectReconBoard(rows,now,{pageSize:100}), second=projectReconBoard(rows,now,{page:2,pageSize:100}), third=projectReconBoard(rows,now,{page:3,pageSize:100});
    expect(first.total).toBe(220); expect(first.cards).toHaveLength(100); expect(third.cards).toHaveLength(20);
    expect(new Set([...first.cards,...second.cards,...third.cards].map(x=>x.id)).size).toBe(220);
    expect(first.lanes.find(x=>x.key==="UNCLASSIFIED")?.count).toBe(110);
    expect(first.lanes.find(x=>x.key==="CUSTOMER_REPAIR")?.count).toBe(110);
    expect(first.columns.reduce((sum,x)=>sum+x.count,0)).toBe(220);
    expect(first.cells.reduce((sum,x)=>sum+x.count,0)).toBe(220);
  });
  it("distinguishes release authorization, ready, shop handoff, customer handover and old exits",()=>{
    const release={id:"release"};
    const ready={disposition:"READY",releaseAuthorizationId:"release"};
    const events=[{eventType:"STAGE_COMPLETED",occurredAt:start,fromStage:"VEHICLE_HANDOVER_SHOP_EXIT",toOperatingState:"CLOSED"}];
    const rows=[
      row("release",{releaseAuthorization:release,origin:"CUSTOMER_REPAIR"}),
      row("ready",{releaseAuthorization:release,deliveryReadinessEvaluations:[ready]}),
      row("shop",{shopReconLifecycle:lifecycle("VEHICLE_HANDOVER_SHOP_EXIT",{operatingState:"CLOSED",events})}),
      row("customer",{origin:"CUSTOMER_REPAIR",closedAt:start,closureEvents:[{type:"CLOSED",occurredAt:start,resultingStage:"CLOSED",keysVerified:true}]}),
      row("old",{closedAt:new Date("2026-11-01"),closureEvents:[{type:"CLOSED",occurredAt:new Date("2026-11-01"),resultingStage:"CLOSED",keysVerified:true}]}),
      row("unverified",{closedAt:start}),
      row("arbitrary-event",{shopReconLifecycle:lifecycle("VEHICLE_HANDOVER_SHOP_EXIT",{operatingState:"CLOSED",events:[{...events[0],eventType:"DRAFT_SAVED"}]})})
    ];
    const board=projectReconBoard(rows,now);
    expect(board.total).toBe(5); expect(board.totals.completed).toBe(2);
    const byId=new Map(board.cards.map(card=>[card.id,card]));
    expect(byId.get("release")?.completionLabel).toBe("Awaiting release");
    expect(byId.get("ready")?.completionLabel).toBe("Ready for inventory handoff");
    expect(byId.get("shop")?.completionLabel).toBe("Shop handoff completed");
    expect(byId.get("customer")?.completionLabel).toBe("Customer handover completed");
    expect(byId.get("arbitrary-event")?.exitAt).toBeNull();
  });
  it("reports current blockers and redacts TV personal and financial content, preserving totals",()=>{
    const source=row("private",{shopReconLifecycle:lifecycle("PARTS_RESOURCE_READINESS",{operatingState:"BLOCKED",blockerCodes:["BLK-FIN-LIMIT_OR_PRICE","untrusted free form"]}),partDemands:[{quantityRequired:2,quantityReserved:1,status:"OPEN"},{quantityRequired:8,quantityReserved:0,status:"CANCELLED"}],estimateVersions:[{status:"PRESENTED",totalCents:12500,authorizations:[]}]});
    const denied=projectReconBoard([source],now), permitted=projectReconBoard([source],now,{canViewEstimate:()=>true}), tv=projectReconBoard([source],now,{tv:true,canViewEstimate:()=>true});
    expect(denied.cards[0].estimateCents).toBeNull();
    expect(permitted.cards[0].estimateCents).toBe(12500);
    expect(tv.totals).toEqual(permitted.totals);
    expect(tv.cards[0]).toMatchObject({owner:null,ownerId:null,location:null,nextAction:null,estimateCents:null,stockOrVin:"BCDEF1",waitingParts:true});
    expect(tv.cards[0].blockers).not.toContain("untrusted free form"); expect(tv.cards[0].blockers).not.toContain("BLK-FIN-LIMIT_OR_PRICE");
    expect(tv.cards[0].blockers).toContain("WAITING_PARTS");
    expect(tv.cards[0].blockers).toContain("WAITING_APPROVAL");
  });
  it("does not treat partial authorization or title exception as a new work prohibition",()=>{
    const source=row("partial",{shopReconLifecycle:lifecycle("PARTS_RESOURCE_READINESS"),estimateVersions:[{status:"PRESENTED",totalCents:12500,authorizations:[{disposition:"PARTIAL"}]}],inventoryUnit:{lifecycleStage:"PURCHASED_OR_TRADE_IN",titleReadiness:[{status:"BLOCKED"}],merchandisingPackage:null}});
    const board=projectReconBoard([source],now);
    expect(board.cards[0]).toMatchObject({approvalStatus:"PARTIAL",approvalPending:false,blockers:["TITLE_NOT_READY"]});
    expect(board.totals.blocked).toBe(0);
  });
  it("reports missing exact legacy stage clock explicitly",()=>{
    expect(projectReconBoard([row()],now).cards[0].stageBusinessMinutes).toBeNull();
    expect(projectReconBoard([row("persisted",{shopReconLifecycle:lifecycle("DIAGNOSIS")})],now).cards[0].stageBusinessMinutes).toBe(720);
  });
  it("computes weekday business windows across spring and fall DST including weekend exclusion",()=>{
    expect(staffedMinutes(new Date("2026-03-06T15:00:00Z"),new Date("2026-03-09T23:00:00Z"))).toBe(1080);
    expect(staffedMinutes(new Date("2026-10-30T14:00:00Z"),new Date("2026-11-02T23:00:00Z"))).toBe(1020);
    expect(staffedMinutes(new Date("2026-12-26T15:00:00Z"),new Date("2026-12-27T23:59:00Z"))).toBe(0);
  });
});
