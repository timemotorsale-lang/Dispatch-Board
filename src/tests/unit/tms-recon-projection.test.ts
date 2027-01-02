import { CARD_TONES, cardPresentation } from "@/features/tms-recon/card-presentation";
import { describe, expect, it } from "vitest";
import { normalizeReconSettings } from "@/server/tms-recon/settings";
import { SHOP_RECON_STAGES } from "@/server/shop-recon/foundation";
import { columnForStage, normalizeReconBoardQuery, projectReconBoard, staffedMinutes, reconAgeBand, RECON_WORK_QUEUES, type ReconSource } from "@/server/tms-recon/projection";
const now = new Date("2026-12-23T20:00:00Z");
const start = new Date("2026-12-22T17:00:00Z");
function row(id="one",patch:Partial<ReconSource>={}):ReconSource {
  return {id,vehicleId:"same-vehicle",repairOrderNumber:"RO-"+id,origin:"INVENTORY_RECON",stage:"INTAKE",operatingState:"ACTIVE",stateReason:null,stageStartedAt:start,openedAt:start,closedAt:null,targetAt:new Date("2026-12-24T20:00:00Z"),nextAction:"staff-only instruction",locationId:"store-one",ownerUser:{id:"staff",name:"Confidential staff"},location:{name:"Confidential location"},vehicle:{year:2020,make:"Honda",model:"Pilot",stockNumber:null,vin:"0123456789ABCDEF1"},serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:null},inspectionVersions:[],diagnosisVersions:[],estimateVersions:[],releaseAuthorization:null,deliveryReadinessEvaluations:[],repairJobs:[],partDemands:[],vendorWorks:[],inventoryUnit:null,closureEvents:[],shopReconLifecycle:null,...patch};
}
function lifecycle(stage:NonNullable<ReconSource["shopReconLifecycle"]>["stage"],patch:Partial<NonNullable<ReconSource["shopReconLifecycle"]>>={}): NonNullable<ReconSource["shopReconLifecycle"]> {
 return {stage,stageStartedAt:start,targetAt:new Date("2026-12-24T20:00:00Z"),operatingState:"ACTIVE",nextAction:"staff-only",zoneCode:"DEMO",blockerCodes:[],events:[],...patch};
}
describe("TMS Recon read-only board projection",()=>{
  it("keeps a scheduled outside vendor order visible before actual vehicle receipt",()=>{
    const projected=projectReconBoard([row("vendor-planned",{serviceVisit:{arrivedAt:null,keysReceivedCount:0,promisedAt:null},vendorWorks:[{status:"SCHEDULED"}],nextAction:"Arrange transport and confirm vendor receipt"})],now,{});
    expect(projected.cards).toHaveLength(1);
    expect(projected.cards[0]).toMatchObject({vendorPending:true,nextAction:"Arrange transport and confirm vendor receipt"});
  });
  it("materializes detail permissions only for visible cards while retaining exact scoped counts and row-specific redaction",()=>{
    const records=Array.from({length:8},(_,i)=>row(`detail-${i}`,{estimateVersions:[{status:"PRESENTED",totalCents:1000+i,authorizations:[]}]}));
    const evaluated:string[]=[];
    const canViewEstimate=(source:ReconSource)=>source.id!=="detail-3";
    const full=projectReconBoard(records,now,{canViewEstimate,canViewParts:()=>true});
    const paged=projectReconBoard(records,now,{page:2,pageSize:2,canViewEstimate,canViewParts:source=>{evaluated.push(source.id);return true;}});
    expect(paged.cards).toEqual(full.cards.slice(2,4));
    expect(evaluated).toEqual(paged.cards.map(card=>card.id));
    expect(paged.cards.find(card=>card.id==="detail-3")?.estimateCents).toBeNull();
    expect(paged.cards.find(card=>card.id==="detail-2")?.estimateCents).toBe(1002);
    expect(paged.queueCounts).toEqual(full.queueCounts);
    expect(paged.scopeTotal).toBe(8);
    expect(paged.totals).toEqual(full.totals);
  });
  it("groups by canonical origin across pages and retains VIN suffix independently of stock or track",()=>{
    const vehicle={year:2026,make:"Toyota",model:"RAV4",stockNumber:"STOCK-01",vin:"2T36CRAV7TC019842"};
    const rows=[row("rapid",{vehicle,trackOverlay:{track:"RAPID",version:1,stale:false}}),row("full",{trackOverlay:{track:"FULL",version:1,stale:false}}),row("legacy"),row("customer",{origin:"CUSTOMER_REPAIR",vehicle})];
    const result=projectReconBoard(rows,now,{pageSize:1});
    expect(result.vehicleGroups).toEqual([{key:"INVENTORY_RECON",label:"Inventory Vehicles",count:3},{key:"CUSTOMER_REPAIR",label:"Customer Vehicles",count:1}]);
    expect(result.vehicleCells?.reduce((sum,cell)=>sum+cell.count,0)).toBe(4);
    const inventory=projectReconBoard(rows,now,{query:{vehicleType:"INVENTORY_RECON"}});
    expect(inventory.cards.map(card=>card.id).sort()).toEqual(["full","legacy","rapid"]);
    expect(inventory.cards.find(card=>card.id==="rapid")).toMatchObject({vinSuffix:"019842",stockOrVin:"STOCK-01",lane:"RAPID"});
    expect(projectReconBoard(rows,now,{query:{vehicleType:"CUSTOMER_REPAIR",q:"019842"}}).cards.map(card=>card.id)).toEqual(["customer"]);
    expect(normalizeReconBoardQuery({vehicleType:"invalid"})).toEqual({});
  });
  it("drills into exactly the scoped metric, stage, and color populations before pagination",()=>{
    const rows=[
      row("plain"),
      row("overdue",{targetAt:start}),
      row("blocked",{shopReconLifecycle:lifecycle("PARTS_RESOURCE_READINESS",{operatingState:"BLOCKED",blockerCodes:["BLK-FIN-LIMIT_OR_PRICE"]})}),
      row("title-only",{inventoryUnit:{lifecycleStage:"PURCHASED_OR_TRADE_IN",titleReadiness:[{status:"BLOCKED"}],merchandisingPackage:null}}),
      row("done",{closedAt:start,closureEvents:[{type:"CLOSED",occurredAt:start,resultingStage:"CLOSED",keysVerified:true}]}),
      row("other-owner",{ownerUser:{id:"other",name:"Other"}}),
      row("pending-approval",{estimateVersions:[{status:"PRESENTED",totalCents:12500,authorizations:[]}]}),
    ];
    const query={owner:"staff"};
    const board=projectReconBoard(rows,now,{query,pageSize:1});
    const full=projectReconBoard(rows,now,{query});
    for(const key of ["open","blocked","overdue","completed"] as const) {
      const result=projectReconBoard(rows,now,{query:{...query,queue:key}});
      expect(result.total).toBe(board.totals[key]);
      expect(result.cards.every(c=>c.ownerId==="staff")).toBe(true);
    }
    expect(projectReconBoard(rows,now,{query:{queue:"blocked"}}).cards.map(c=>c.id)).not.toContain("title-only");
    for(const column of board.columns) {
      expect(projectReconBoard(rows,now,{query:{...query,queue:`stage:${column.key}`}}).total).toBe(column.count);
    }
    for(const [tone] of CARD_TONES) {
      const result=projectReconBoard(rows,now,{query:{...query,queue:`tone:${tone}`}});
      expect(result.cards.map(c=>c.id)).toEqual(full.cards.filter(c=>cardPresentation(c).tone===tone).map(c=>c.id));
    }
    expect(projectReconBoard(rows,now,{query:{queue:"approvals"}}).total).toBe(board.exceptions?.approvals);
    expect(projectReconBoard(rows,now,{query:{queue:"qc-review"}}).total).toBe(board.exceptions?.qcExceptions);
    expect(normalizeReconBoardQuery({queue:"unrecognized"})).toEqual({});
    expect(normalizeReconBoardQuery({queue:"stage:REPAIR"})).toEqual({queue:"stage:REPAIR"});
  });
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
  it("uses a confirmed canonical reopen instead of stale closed lifecycle actions and readiness",()=>{
    const reopenedAt=new Date(+now-5*60_000);
    const prior=lifecycle("VEHICLE_HANDOVER_SHOP_EXIT",{version:5,operatingState:"CLOSED",nextAction:"Old shop exit",blockerCodes:["BLK-SCOPE-CHANGED"],events:[{eventType:"STAGE_COMPLETED",occurredAt:start,fromStage:"VEHICLE_HANDOVER_SHOP_EXIT",toOperatingState:"CLOSED"}]});
    const closure={type:"REOPENED",occurredAt:reopenedAt,resultingStage:"HANDOFF",keysVerified:false};
    const reopened=row("reopened",{origin:"CUSTOMER_REPAIR",stage:"HANDOFF",operatingState:"ACTIVE",stageStartedAt:reopenedAt,nextAction:"Review reopened service close",shopReconLifecycle:prior,closureEvents:[closure],releaseAuthorization:{id:"old"},deliveryReadinessEvaluations:[{disposition:"READY",releaseAuthorizationId:"old"}]});
    const sibling=row("sibling",{closedAt:start,closureEvents:[{type:"CLOSED",occurredAt:start,resultingStage:"CLOSED",keysVerified:true}],shopReconLifecycle:prior});
    const board=projectReconBoard([reopened,sibling],now,{canComplete:()=>true});
    const card=board.cards.find(x=>x.id==="reopened")!;
    expect(card).toMatchObject({column:"DONE",stage:"VEHICLE_HANDOVER_SHOP_EXIT",operatingState:"ACTIVE",exitAt:null,completionLabel:"Reopened — review handoff",nextAction:"Review reopened service close",stageElapsedMinutes:5,lifecycleVersion:null,canComplete:false,canOpenMilestones:false,blockers:[]});
    expect(board.totals).toMatchObject({open:1,completed:1});
    expect(projectReconBoard([reopened,sibling],now,{query:{recent:true}}).cards.map(c=>c.id)).toEqual(["sibling"]);
    expect(projectReconBoard([reopened],now,{tv:true}).cards[0]).toMatchObject({operatingState:"ACTIVE",completionLabel:"Reopened — review handoff",nextAction:null});
    expect(prior).toMatchObject({operatingState:"CLOSED",version:5,nextAction:"Old shop exit"});
    // A genuinely active lifecycle still owns current actions after a reopen.
    const active=row("active",{...reopened,id:"active",shopReconLifecycle:lifecycle("DIAGNOSIS",{version:6})});
    expect(projectReconBoard([active],now).cards[0]).toMatchObject({stage:"DIAGNOSIS",lifecycleVersion:6,operatingState:"ACTIVE"});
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
  it("projects only evidenced current blocker age and omits it from the TV payload",()=>{
    const holdAt=new Date(+now-120*60_000);
    const source=row("blocker",{shopReconLifecycle:lifecycle("PARTS_RESOURCE_READINESS",{version:3,operatingState:"WAITING",blockerCodes:["BLK-WAITING_PARTS"],events:[{sequence:3,eventType:"STAGE_MOVED",fromStage:"REPAIR_EXECUTION",toStage:"PARTS_RESOURCE_READINESS",fromOperatingState:"ACTIVE",toOperatingState:"WAITING",occurredAt:holdAt,payload:{returnReason:"PARTS_NOT_READY"}}]}),partDemands:[{quantityRequired:2,quantityReserved:0,status:"OPEN"}]});
    expect(projectReconBoard([source],now).cards[0].blockerAges).toEqual({"BLK-WAITING_PARTS":{minutes:120,source:"Current canonical hold"}});
    expect(projectReconBoard([source],now,{tv:true}).cards[0]).not.toHaveProperty("blockerAges");
  });
  it("uses the canonical parts gate rather than stale WAITING_PARTS job status",()=>{
    const job={status:"WAITING_PARTS",partsRequired:true,executionBlockerReason:null,qcFailedAt:null,qcPassedAt:null,dispatches:[],partDemands:[{partId:"part",status:"RESERVED",quantityRequired:1,quantityReserved:1}]};
    const reserved=row("reserved",{repairJobs:[job]});
    expect(projectReconBoard([reserved],now).cards[0]).toMatchObject({waitingParts:false,partsReadyForAssignment:true,blockers:["WAITING_ASSIGNMENT"]});
    const installed=row("installed",{repairJobs:[{...job,partDemands:[{...job.partDemands[0],status:"RELEASED",quantityReserved:0}],partCustodyEvents:[{partId:"part",type:"INSTALL",quantity:1}]}]});
    expect(projectReconBoard([installed],now).cards[0]).toMatchObject({waitingParts:false,partsReadyForAssignment:true});
    const unsafe=row("unsafe",{repairJobs:[{...job,executionBlockerReason:"Additional issue"}]});
    expect(projectReconBoard([unsafe],now).cards[0]).toMatchObject({waitingParts:true,partsReadyForAssignment:false});
    const missing=row("missing",{repairJobs:[job],partDemands:[{quantityRequired:2,quantityReserved:0,status:"OPEN"}]});
    expect(projectReconBoard([missing],now).cards[0]).toMatchObject({waitingParts:true,partsReadyForAssignment:false});
  });
  it("reports missing exact legacy stage clock explicitly",()=>{
    expect(projectReconBoard([row()],now).cards[0].stageBusinessMinutes).toBeNull();
    expect(projectReconBoard([row("persisted",{shopReconLifecycle:lifecycle("DIAGNOSIS")})],now).cards[0].stageBusinessMinutes).toBe(720);
  });
  it("searches all scoped rows before pagination using tokens across vehicle, RO, VIN, stock, customer and assignee",()=>{
    const target=row("z-special",{origin:"CUSTOMER_REPAIR",vehicle:{year:2019,make:"Honda",model:"Pilot",color:"Blue",vin:"5FNYF6H59KB012345",stockNumber:"STOCK77"},customerName:"Synthetic Customer",ownerUser:{id:"owner",name:"Service Advisor"},repairJobs:[{status:"IN_PROGRESS",qcFailedAt:null,qcPassedAt:null,partDemands:[],dispatches:[{technicianUserId:"tech",technicianUser:{name:"Assigned Technician"}}]}]});
    const rows=[...Array.from({length:210},(_,i)=>row(String(i),{vehicle:{year:2020,make:"Ford",model:"Fusion",vin:null,stockNumber:null}})),target];
    expect(projectReconBoard(rows,now).cards.some(card=>card.id===target.id)).toBe(false);
    for(const q of ["2019 honda PILOT","2019 Honda Pilot 5FNYF6H59KB012345","2020 Honda Pilot 5FNYF6H59KB012345","RO-z-special","5fnyf6h59kb012345","012345","stock77","Synthetic Customer","Service Advisor","Assigned Technician","2019 technician","2019 blue"]) {
      const found=projectReconBoard(rows,now,{query:{q},page:9,canViewIdentity:()=>true});
      expect(found.scopeTotal).toBe(211);expect(found.total).toBe(1);expect(found.page).toBe(1);
      expect(found.cards.map(card=>card.id)).toEqual(["z-special"]);
      expect(found.cells.reduce((sum,cell)=>sum+cell.count,0)).toBe(1);
      expect(found.cards[0]).toMatchObject({customerName:"Synthetic Customer",vin:"5FNYF6H59KB012345",color:"Blue"});
    }
    expect(projectReconBoard(rows,now,{query:{q:"2019 Ford"}}).total).toBe(0);
    expect(projectReconBoard(rows,now,{query:{q:"5fnyf6h59kb012345"}}).total).toBe(0);
    expect(projectReconBoard(rows,now,{query:{q:"2020 Honda Pilot 5FNYF6H59KB012345"}}).total).toBe(0);
  });
  it("filters by scoped owner and actual staged/active technician assignments with exact aggregate counts",()=>{
    const mine=row("mine",{ownerUser:{id:"me",name:"Myself"},origin:"CUSTOMER_REPAIR"});
    const assigned=row("assigned",{ownerUser:{id:"advisor",name:"Advisor"},repairJobs:[{status:"IN_PROGRESS",qcFailedAt:null,qcPassedAt:null,partDemands:[],dispatches:[{technicianUserId:"me"}]}]});
    const cancelled=row("cancelled",{repairJobs:[{status:"CANCELLED",qcFailedAt:null,qcPassedAt:null,partDemands:[],dispatches:[{technicianUserId:"me"}]}]});
    const rows=[mine,assigned,cancelled];
    const board=projectReconBoard(rows,now,{actorId:"me",query:{mine:true}});
    expect(board.total).toBe(2);expect(board.scopeTotal).toBe(3);
    expect(new Set(board.cards.map(card=>card.id))).toEqual(new Set(["mine","assigned"]));
    expect(board.ownerOptions.map(owner=>owner.id)).toEqual(["advisor","staff","me"]);
    expect(projectReconBoard(rows,now,{query:{owner:"advisor"}}).cards.map(card=>card.id)).toEqual(["assigned"]);
    expect(projectReconBoard(rows,now,{actorId:"me",query:{mine:true,lane:"CUSTOMER_REPAIR"}}).cards.map(card=>card.id)).toEqual(["mine"]);
  });
  it("filters overdue, parts, approval, vendor, QC, promise and recent completion without truncating counts",()=>{
    const late=row("late",{origin:"CUSTOMER_REPAIR",shopReconLifecycle:lifecycle("AUTHORIZATION",{targetAt:start}),serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:new Date("2026-12-23T16:00:00Z")},estimateVersions:[{status:"PRESENTED",totalCents:9000,authorizations:[]}]});
    const parts=row("parts",{shopReconLifecycle:lifecycle("PARTS_RESOURCE_READINESS"),partDemands:[{status:"OPEN",quantityRequired:1,quantityReserved:0}],vendorWorks:[{status:"AT_VENDOR"}]});
    const qc=row("qc",{shopReconLifecycle:lifecycle("QUALITY_CONTROL_ROAD_TEST")});
    const recent=row("recent",{closedAt:start,closureEvents:[{type:"CLOSED",occurredAt:start,resultingStage:"CLOSED",keysVerified:true}]});
    const rows=[late,parts,qc,recent];
    for(const [query,id] of [[{overdue:true},"late"],[{approval:true},"late"],[{parts:true},"parts"],[{vendor:true},"parts"],[{qc:true},"qc"],[{promise:"today"},"late"],[{promise:"overdue"},"late"],[{promise:"any"},"late"],[{recent:true},"recent"],[{column:"QC_PHOTOS"},"qc"],[{lane:"CUSTOMER_REPAIR",column:"APPROVAL"},"late"]] as const) {
      const result=projectReconBoard(rows,now,{query,pageSize:1});
      expect(result.scopeTotal).toBe(4);expect(result.total).toBe(1);expect(result.cards[0].id).toBe(id);
      expect(result.totals.open+result.totals.completed).toBe(1);
    }
  });
  it("retains canonical version and exact consecutive step only for persisted valid rows and redacts TV mutation/filter state",()=>{
    const persisted=row("persisted",{shopReconLifecycle:lifecycle("DIAGNOSIS",{version:7}),customerName:"Private customer"});
    const legacy=row("legacy",{stage:"DIAGNOSIS"});
    const board=projectReconBoard([persisted,legacy],now,{canComplete:()=>true,canViewParts:()=>true,canViewVehicle:()=>true,canCreate:true});
    expect(board.canCreate).toBe(true);
    expect(board.cards.find(card=>card.id==="persisted")).toMatchObject({lifecycleVersion:7,nextStage:"FINDINGS_REPAIR_PLAN",nextColumn:"APPROVAL",canComplete:true,canViewParts:true,canViewVehicle:true});
    expect(board.cards.find(card=>card.id==="legacy")).toMatchObject({lifecycleVersion:null,nextStage:null,nextColumn:null,canComplete:false});
    const tv=projectReconBoard([persisted,legacy],now,{tv:true,query:{q:"Private customer",mine:true},actorId:"staff",canComplete:()=>true,canViewParts:()=>true,canViewVehicle:()=>true,canCreate:true});
    expect(tv.total).toBe(2);expect(tv.query).toEqual({});expect(tv.ownerOptions).toEqual([]);expect(tv.canCreate).toBe(false);
    expect(tv.cards[0]).toMatchObject({lifecycleVersion:null,nextStage:null,nextColumn:null,canComplete:false,canViewParts:false,canViewVehicle:false,assignedToMe:false});
    expect(JSON.stringify(tv)).not.toContain("Private customer");
    expect(normalizeReconBoardQuery({q:"   test ",lane:"bogus",column:"REPAIR",owner:["x"],mine:"1",recent:"false",promise:"today"})).toEqual({q:"test",column:"REPAIR",mine:true,promise:"today"});
  });
  it("computes weekday business windows across spring and fall DST including weekend exclusion",()=>{
    expect(staffedMinutes(new Date("2026-03-06T15:00:00Z"),new Date("2026-03-09T23:00:00Z"))).toBe(1080);
    expect(staffedMinutes(new Date("2026-10-30T14:00:00Z"),new Date("2026-11-02T23:00:00Z"))).toBe(1020);
    expect(staffedMinutes(new Date("2026-12-26T15:00:00Z"),new Date("2026-12-27T23:59:00Z"))).toBe(0);
  });
});

describe("M3 track classification projection",()=>{
  it("projects current Rapid, flags stale Rapid without silently retaining it, and preserves conservative Full",()=>{
    const board=projectReconBoard([row("rapid",{trackOverlay:{track:"RAPID",version:1,stale:false}}),row("stale",{trackOverlay:{track:"RAPID",version:2,stale:true}}),row("full",{trackOverlay:{track:"FULL",version:1,stale:true}})],now,{canAssess:()=>true});
    const cards=new Map(board.cards.map(card=>[card.id,card]));
    expect(cards.get("rapid")).toMatchObject({lane:"RAPID",trackVersion:1,canAssess:true});
    expect(cards.get("stale")).toMatchObject({lane:"UNCLASSIFIED",trackStale:true});
    expect(cards.get("full")).toMatchObject({lane:"FULL",trackStale:true});
    expect(board.lanes.map(l=>l.count)).toEqual([1,1,0,1]);
  });
});

describe("verified inventory signals",()=>{
 it("prioritizes reserved inventory and calculates frontline time from recorded events, not shop exit",()=>{
   const acquired=new Date("2026-12-20T12:00:00Z"), released=new Date("2026-12-23T12:00:00Z");
   const inventoryUnit={lifecycleStage:"RESERVED_DEAL_PENDING",financialAcquiredAt:acquired,stateEvents:[{occurredAt:released}],titleReadiness:[],merchandisingPackage:null};
   const open=projectReconBoard([row("reserved",{inventoryUnit})],now).cards[0];
   expect(open.priority?.tier).toBe(3);expect(open.clocks?.t2lMinutes).toBe(4320);
   const closed=projectReconBoard([row("closed",{inventoryUnit,shopReconLifecycle:lifecycle("VEHICLE_HANDOVER_SHOP_EXIT",{operatingState:"CLOSED",events:[{eventType:"STAGE_COMPLETED",occurredAt:start,fromStage:"VEHICLE_HANDOVER_SHOP_EXIT",toOperatingState:"CLOSED"}]})})],now).cards[0];
   expect(closed.clocks?.t2lMinutes).toBe(4320);
   expect(projectReconBoard([row("missing",{inventoryUnit:{...inventoryUnit,stateEvents:[]}})],now).cards[0].clocks?.t2lMinutes).toBeNull();
 });
});

describe("M4 exception queue foundation",()=>{
 it("counts scoped approval and QC review queues independent of the current page, and hides them on TV",()=>{
  const approval=row("pending",{shopReconLifecycle:lifecycle("AUTHORIZATION"),estimateVersions:[{version:3,status:"PRESENTED",totalCents:20000,authorizations:[]}]});
  const partial=row("partial",{estimateVersions:[{version:2,status:"PRESENTED",totalCents:20000,authorizations:[{disposition:"PARTIAL"}]}]});
  const qc=row("qc",{shopReconLifecycle:lifecycle("QUALITY_CONTROL_ROAD_TEST")});
  const board=projectReconBoard([approval,partial,qc],now,{query:{q:"qc"},pageSize:1});
  expect(board.exceptions).toMatchObject({approvals:2,qcExceptions:1});
  const queue=projectReconBoard([approval,partial,qc],now,{query:{approval:true}});
  expect(queue.total).toBe(2);expect(queue.cards.find(c=>c.id==="pending")?.approvalRevision).toBe(3);
  const tv=projectReconBoard([approval,partial,qc],now,{tv:true});expect(tv.exceptions).toBeUndefined();expect(tv.cards.every(c=>c.approvalRevision===undefined)).toBe(true);
 });
});

describe("M5 independent open aging snapshot",()=>{
 it("uses Central calendar day boundaries and exact bands with unknown future evidence",()=>{
  const anchor=new Date("2026-12-23T06:01:00Z");
  expect(reconAgeBand(new Date("2026-12-23T05:59:00Z"),anchor)).toBe("D1_2");
  expect(reconAgeBand(new Date("2026-12-23T06:00:00Z"),anchor)).toBe("SAME_DAY");
  expect([2,3,5,6,10,11,15,16,30,31].map(days=>reconAgeBand(new Date(+anchor-days*86400000),anchor))).toEqual(["D1_2","D3_5","D3_5","D6_10","D6_10","D11_15","D11_15","D16_30","D16_30","OVER_30"]);
  expect(reconAgeBand(new Date(+anchor+1),anchor)).toBe("UNKNOWN");
 });
 it("reconciles scoped open counts to actual matching rows before pagination and excludes closed records and TV",()=>{
  const rows=[row("today",{openedAt:now}),row("older",{openedAt:new Date(+now-31*86400000)}),row("recent",{closedAt:start,closureEvents:[{type:"CLOSED",occurredAt:start,resultingStage:"CLOSED",keysVerified:true}]})];
  const board=projectReconBoard(rows,now,{query:{q:"today"},pageSize:1});
  expect(board.performance?.openCount).toBe(2);expect(board.performance?.openAging.reduce((n,b)=>n+b.count,0)).toBe(2);
  const drill=projectReconBoard(rows,now,{query:{age:"OVER_30"}});expect(drill.cards.map(c=>c.id)).toEqual(["older"]);expect(drill.total).toBe(1);
  expect(projectReconBoard(rows,now,{tv:true}).performance).toBeUndefined();
 });
});

it("does not reclassify a verified completed Rapid order after later settings changes",()=>{
 const order=row("done",{trackOverlay:{track:"RAPID",version:1,stale:true},closedAt:start,closureEvents:[{type:"CLOSED",occurredAt:start,resultingStage:"CLOSED",keysVerified:true}]});
 const card=projectReconBoard([order],now).cards[0];expect(card).toMatchObject({lane:"RAPID",column:"DONE",trackStale:false,canAssess:false});
});

it("projects exact active own-job shortcuts, not other users, staged jobs, closed jobs or TV",()=>{
 const dispatch={status:"ACTIVE",position:"CURRENT",locationId:"store-one",technicianUserId:"staff"};
 const job={id:"job-1",jobNumber:"JOB-1",status:"DISPATCHED",qcFailedAt:null,qcPassedAt:null,partDemands:[],dispatches:[dispatch],laborClocks:[]};
 const source=row("shortcuts",{repairJobs:[job,{...job,id:"other",dispatches:[{...dispatch,technicianUserId:"other"}]},{...job,id:"staged",dispatches:[{...dispatch,status:"STAGED"}]},{...job,id:"wrong-site",dispatches:[{...dispatch,locationId:"other-site"}]},{...job,id:"complete",status:"READY_FOR_QC"}]});
 const opts={actorId:"staff",query:{mine:true},canExecuteJob:()=>true,canUploadPhoto:()=>true};
 const card=projectReconBoard([source],now,opts).cards[0];
 expect(card.myWorkJobs).toEqual([{id:"job-1",label:"JOB-1",actions:["START","PROGRESS","FINDING"]}]);
 expect(card.canUploadPhoto).toBe(true);
 expect(projectReconBoard([source],now,{...opts,canExecuteJob:()=>false,canUploadPhoto:()=>false}).cards[0].myWorkJobs).toEqual([]);
 expect(projectReconBoard([source],now,{...opts,tv:true}).cards[0].myWorkJobs).toBeUndefined();
 const running=row("running",{repairJobs:[{...job,status:"IN_PROGRESS",laborClocks:[{state:"RUNNING",technicianUserId:"staff",accumulatedMinutes:10}]}]});
 expect(projectReconBoard([running],now,opts).cards[0].myWorkJobs?.[0].actions).toEqual(["FINISH","PROGRESS","FINDING"]);
});
describe("Enterprise Recon work queues and next action",()=>{
  const job=(status:string)=>({status,qcFailedAt:null,qcPassedAt:null,partDemands:[],dispatches:[]});
  it("uses a union of evidenced exceptions, exact scope and complete counts before pagination",()=>{
    const past=new Date(+now-60_000);
    const dueToday=new Date(+now+60_000);
    const sources=[
      row("both",{origin:"CUSTOMER_REPAIR",targetAt:past,serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:past},shopReconLifecycle:lifecycle("SAFETY_MOBILITY_TRIAGE",{targetAt:past,blockerCodes:["BLK-SAFE-VEHICLE_HAZARD"]})}),
      row("due",{origin:"CUSTOMER_REPAIR",serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:dueToday}}),
      row("assign",{repairJobs:[job("READY_FOR_REPAIR")]}),
      row("qc",{repairJobs:[job("READY_FOR_QC")]}),
      row("parts",{repairJobs:[{...job("WAITING_PARTS"),partDemands:[{quantityRequired:1,quantityReserved:0,status:"OPEN"}]}]}),
      row("vendor-delay",{vendorWorks:[{status:"AT_VENDOR",expectedReturnAt:past,sentAt:start}]}),
      row("vendor-approval",{vendorWorks:[{status:"APPROVAL_NEEDED",sentAt:start}]}),
      row("plain"),
      row("other-owner",{ownerUser:{id:"other",name:"Other"},targetAt:past}),
    ];
    const scope={owner:"staff"};
    const overview=projectReconBoard(sources,now,{pageSize:1,query:scope});
    expect(overview.queueCounts).toMatchObject({"needs-attention":7,"ready-to-assign":1,"ready-for-qc":1,"stage-overdue":1,"promise-overdue":1,"promise-due-today":1,"safety-qc":1,"waiting-parts":1,"delayed-vendor":1,"approvals":1});
    const selected=projectReconBoard(sources,now,{pageSize:1,query:{...scope,queue:"ready-to-assign"}});
    expect(selected.cards.map(c=>c.id)).toEqual(["assign"]);
    expect(selected.queueCounts).toEqual(overview.queueCounts);
    for (const queue of RECON_WORK_QUEUES) {
      const query={...scope,queue};
      expect(normalizeReconBoardQuery(query)).toEqual(query);
      expect(projectReconBoard(sources,now,{pageSize:1,query}).total).toBe(overview.queueCounts![queue]);
    }
    const attention=projectReconBoard(sources,now,{query:{...scope,queue:"needs-attention"}});
    expect(attention.total).toBe(7);
    expect(attention.cards.map(c=>c.id).sort()).toEqual(["assign","both","due","parts","qc","vendor-approval","vendor-delay"]);
  });
  it("keeps stage and customer promise deadlines separate and only promotes evidenced ready jobs",()=>{
    const past=new Date(+now-60_000);
    const sources=[
      row("inventory",{serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:past}}),
      row("stage",{targetAt:past}),
      row("customer",{origin:"CUSTOMER_REPAIR",serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:past}}),
      row("missing",{origin:"CUSTOMER_REPAIR",serviceVisit:{arrivedAt:start,keysReceivedCount:1,promisedAt:past},customerPromise:{state:"UNAVAILABLE",version:0,currentPromiseAt:null,originalPromiseAt:null,canView:false}}),
      row("assigned",{repairJobs:[{...job("READY_FOR_REPAIR"),dispatches:[{status:"STAGED",technicianUserId:"tech"}]}]}),
      row("failed",{repairJobs:[{...job("READY_FOR_QC"),qcFailedAt:start}]}),
    ];
    expect(projectReconBoard(sources,now,{query:{queue:"stage-overdue"}}).cards.map(c=>c.id)).toEqual(["stage"]);
    expect(projectReconBoard(sources,now,{query:{queue:"promise-overdue"}}).cards.map(c=>c.id)).toEqual(["customer"]);
    expect(projectReconBoard(sources,now,{query:{queue:"ready-to-assign"}}).total).toBe(0);
    expect(projectReconBoard(sources,now,{query:{queue:"ready-for-qc"}}).total).toBe(0);
    expect(projectReconBoard(sources,now,{query:{queue:"safety-qc"}}).cards.map(c=>c.id)).toEqual(["failed"]);
  });
  it("uses recorded planned vendor state and truthful custody and redacts TV and withheld identity",()=>{
    const source=row("vendor",{vehicle:{year:2020,make:"Honda",model:"Pilot",vin:"5FNYF6H59KB012345",stockNumber:"STOCK-1",color:"Blue"},actualLocation:null,serviceVisit:{arrivedAt:null,keysReceivedCount:0,promisedAt:null},vendorWorks:[{status:"SCHEDULED",sentAt:null,vendorName:"Vendor A",expectedReturnAt:null}]});
    const visible=projectReconBoard([source],now,{canViewIdentity:()=>true}).cards[0];
    expect(visible).toMatchObject({vin:"5FNYF6H59KB012345",color:"Blue",actualLocation:null,plannedDestination:"Vendor A",bestNextAction:{label:"Arrange transport / record receipt",stage:null,reason:"Actual vendor receipt not recorded"}});
    expect(projectReconBoard([source],now).cards[0].vin).toBeNull();
    const received=row("received",{...source,id:"received",actualLocation:"Vendor A",vendorWorks:[{status:"ESTIMATE_NEEDED",sentAt:start,vendorName:"Vendor A"}]});
    expect(projectReconBoard([received],now).cards[0]).toMatchObject({actualLocation:"Vendor A",plannedDestination:null,bestNextAction:{label:"Record vendor estimate and scope"}});
    const failedVendor=row("failed-vendor",{vendorWorks:[{status:"QC_REQUIRED",sentAt:start,returnedAt:now,events:[{id:"recorded-fail"}]}]});
    expect(projectReconBoard([failedVendor],now,{query:{queue:"safety-qc"}}).cards[0]).toMatchObject({qcStatus:"FAILED",readyForQc:false,bestNextAction:{label:"Review failed vendor QC"}});
    expect(projectReconBoard([failedVendor],now,{query:{queue:"ready-for-qc"}}).total).toBe(0);
    const tv=projectReconBoard([source],now,{tv:true,canViewIdentity:()=>true});
    expect(tv.cards[0]).not.toHaveProperty("vin");
    expect(tv.cards[0]).not.toHaveProperty("bestNextAction");
    expect(tv.cards[0]).not.toHaveProperty("plannedDestination");
    expect(tv).not.toHaveProperty("queueCounts");
    expect(JSON.stringify(tv)).not.toContain("Vendor A");
  });
  it("uses role-gated links; never asks for authorization before an estimate or promotes failed QC",()=>{
    const missing=row("missing",{shopReconLifecycle:lifecycle("AUTHORIZATION")});
    const permit=projectReconBoard([missing],now,{canComplete:()=>true}).cards[0];
    expect(permit.bestNextAction).toEqual({label:"Prepare estimate",stage:"FINDINGS_REPAIR_PLAN",reason:"Estimate not recorded",resolver:"Shop operations"});
    expect(projectReconBoard([missing],now,{canComplete:()=>false}).cards[0].bestNextAction).toEqual({label:"Open RO",stage:null,reason:"Estimate not recorded",resolver:"Shop operations"});
    const failed=row("failed",{repairJobs:[{...job("READY_FOR_QC"),qcFailedAt:start}]});
    expect(projectReconBoard([failed],now,{canComplete:()=>true}).cards[0].bestNextAction?.label).toBe("Review failed QC");
  });
  it("sorts full filtered sets before pagination and keeps unrecorded stage ages last",()=>{
    const sources=[row("z",{vehicle:{year:2020,make:"Z",model:"A",stockNumber:"Z",vin:null}}),row("a",{vehicle:{year:2020,make:"A",model:"A",stockNumber:"A",vin:null},shopReconLifecycle:lifecycle("DIAGNOSIS")})];
    expect(projectReconBoard(sources,now,{query:{sort:"vehicle"},pageSize:1}).cards[0].id).toBe("a");
    expect(projectReconBoard(sources,now,{query:{sort:"stage-age"},pageSize:1}).cards[0].id).toBe("a");
    expect(normalizeReconBoardQuery({sort:"unsupported"})).toEqual({});
  });
});

describe("Current Recon policy and identity",()=>{
  it("counts stalled work in the exact advisory queue, excludes unknown and completed rows, honors progress and disabled thresholds",()=>{
    const records=[
      row("old",{shopReconLifecycle:lifecycle("DIAGNOSIS")}),
      row("progress",{shopReconLifecycle:lifecycle("DIAGNOSIS",{events:[{eventType:"STAGE_EVIDENCE_PUBLISHED",fromStage:"DIAGNOSIS",toStage:"DIAGNOSIS",toOperatingState:"ACTIVE",occurredAt:new Date("2026-12-23T19:00:00Z")}]})}),
      row("draft",{shopReconLifecycle:lifecycle("DIAGNOSIS",{events:[{eventType:"DRAFT_SAVED",fromStage:"DIAGNOSIS",toStage:"DIAGNOSIS",toOperatingState:"ACTIVE",occurredAt:new Date("2026-12-23T19:00:00Z")}]})}),
      row("legacy"),
      row("scope-conflict",{shopReconLifecycle:lifecycle("DIAGNOSIS",{locationId:"another-store"})}),
      row("truncated",{shopReconLifecycle:lifecycle("DIAGNOSIS",{events:Array.from({length:501},()=>({eventType:"DRAFT_SAVED",fromStage:"DIAGNOSIS",toStage:"DIAGNOSIS",toOperatingState:"ACTIVE",occurredAt:new Date("2026-12-23T19:00:00Z")}))})}),
      row("done",{closedAt:start,closureEvents:[{type:"CLOSED",occurredAt:start,resultingStage:"CLOSED",keysVerified:true}]}),
    ];
    const board=projectReconBoard(records,now,{query:{queue:"stalled"},pageSize:1});
    expect(board.total).toBe(2);expect(board.queueCounts?.stalled).toBe(2);
    expect(board.cards[0].stallMinutes).toBeGreaterThanOrEqual(540);
    expect(board.cards[0].blockers).not.toContain("STALLED");
    expect(projectReconBoard(records,now).cards.find(c=>c.id==="truncated")).toMatchObject({stalled:false,stallMinutes:null,lastProgressAt:null});
    expect(projectReconBoard(records,now).cards.find(c=>c.id==="scope-conflict")).toMatchObject({stalled:false,atRisk:false,stagePolicyMinutes:null,stallMinutes:null,lastProgressAt:null});
    expect(projectReconBoard(records,now,{settingsByLocation:new Map([["store-one",normalizeReconSettings({stallBusinessMinutes:null})]]),query:{queue:"stalled"}}).total).toBe(0);
  });
  it("uses stage clock policy and displays exact customer identity only on customer repair; keeps TV and VIN-restricted stock safe",()=>{
    const vehicle={...row().vehicle,color:"Red",stockNumber:"0123456789ABCDEF1"};
    const records=[row("customer",{origin:"CUSTOMER_REPAIR",customerName:"Customer A",vehicle,shopReconLifecycle:lifecycle("DIAGNOSIS",{targetAt:new Date("2026-12-23T21:00:00Z")})}),row("inventory",{customerName:"Unrelated Hidden",vehicle})];
    const work=projectReconBoard(records,now,{query:{queue:"at-risk"},settingsByLocation:new Map([["store-one",normalizeReconSettings({stageClock:"CALENDAR"})]])});
    expect(work.cards[0]).toMatchObject({customerName:"Customer A",color:"Red",stockOrVin:"ABCDEF1".slice(-6),vin:null,atRisk:true,stageClock:"CALENDAR",stagePolicyMinutes:1620});
    expect(work.cards[0].stageOverdue).toBe(false);
    expect(projectReconBoard(records,now,{query:{q:"Unrelated Hidden"}}).total).toBe(0);
    expect(projectReconBoard(records,now,{query:{q:vehicle.vin!}}).total).toBe(0);
    expect(JSON.stringify(projectReconBoard(records,now,{tv:true}))).not.toContain("Customer A");
    expect(JSON.stringify(projectReconBoard(records,now,{tv:true}))).not.toContain(vehicle.vin);
  });
});
