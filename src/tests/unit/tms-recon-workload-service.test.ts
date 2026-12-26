import { describe,expect,it,vi } from "vitest";
const db=vi.hoisted(()=>({location:{findMany:vi.fn()},schedulableResource:{findMany:vi.fn()},userLocationAccess:{findMany:vi.fn()},repairJobDispatch:{findMany:vi.fn()},repairJob:{findMany:vi.fn()},boardDay:{findUnique:vi.fn()},technicianQualification:{findMany:vi.fn()},timeAttendanceSession:{findMany:vi.fn()},staffDay:{findMany:vi.fn()},vehicleCapabilityGrant:{findMany:vi.fn()}}));
vi.mock("@/server/db/client",()=>({prisma:db}));
import { reconStaffAvailability,projectReconDispatcher,getReconWorkload, remainingGuideMinutes } from "@/server/tms-recon/workload-service";
import { DEFAULT_RECON_SETTINGS } from "@/server/tms-recon/settings";

const now=new Date("2026-12-23T16:00:00Z"),day=new Date("2026-12-23T00:00:00Z");
const input=()=>({active:true,resourceStatus:"ACTIVE",windows:[{businessDay:"WEDNESDAY",opensAtMinute:540,closesAtMinute:1080,capacityOverride:null,validFrom:day,validTo:null}],unavailable:false,locationAccess:true,staffDay:{status:"ACTIVE",startAcknowledgedAt:new Date("2026-12-23T15:00:00Z"),startingBlockerCode:null,closedAt:null},attendance:[{state:"OPEN",openedAt:new Date("2026-12-23T15:00:00Z"),closedAt:null,onBreak:false}],now,settings:DEFAULT_RECON_SETTINGS});
const candidate=(userId:string,verified=true)=>({userId,name:userId,verified,sourceId:`source-${userId}`});
describe("Recon real staffing evidence",()=>{
  it("requires current shift, attendance, workday and scoped resource",()=>{
    expect(reconStaffAvailability(input())).toBe(true);
    expect(reconStaffAvailability({...input(),attendance:[]})).toBeNull();
    expect(reconStaffAvailability({...input(),staffDay:null})).toBeNull();
    expect(reconStaffAvailability({...input(),windows:[]})).toBeNull();
    expect(reconStaffAvailability({...input(),locationAccess:false})).toBe(false);
    expect(reconStaffAvailability({...input(),active:false})).toBe(false);
  });
  it("distinguishes absence, closed workday, crossed schedule and conflicting attendance",()=>{
    expect(reconStaffAvailability({...input(),unavailable:true})).toBe(false);
    expect(reconStaffAvailability({...input(),staffDay:{...input().staffDay,status:"CLOSED"}})).toBe(false);
    expect(reconStaffAvailability({...input(),attendance:[{...input().attendance[0],onBreak:true}]})).toBe(false);
    expect(reconStaffAvailability({...input(),attendance:[{...input().attendance[0],state:"EXCEPTION"}]})).toBeNull();
    expect(reconStaffAvailability({...input(),attendance:[...input().attendance,...input().attendance]})).toBeNull();
    expect(reconStaffAvailability({...input(),settings:{...DEFAULT_RECON_SETTINGS,holidays:["2026-12-23"]}})).toBe(false);
    expect(reconStaffAvailability({...input(),windows:[{...input().windows[0],capacityOverride:0}]})).toBe(false);
    expect(reconStaffAvailability({...input(),windows:[{...input().windows[0],closesAtMinute:600}]})).toBe(false);
  });
  it("honors a prior date's valid overnight window",()=>{
    const overnight={...input(),now:new Date("2026-12-23T07:00:00Z"),windows:[{...input().windows[0],businessDay:"TUESDAY",opensAtMinute:1320,closesAtMinute:180,validFrom:new Date("2026-12-22T00:00:00Z"),validTo:new Date("2026-12-22T00:00:00Z")}],staffDay:{...input().staffDay,startAcknowledgedAt:new Date("2026-12-23T06:30:00Z")},attendance:[{...input().attendance[0],openedAt:new Date("2026-12-23T04:00:00Z")}]};
    expect(reconStaffAvailability(overnight)).toBe(true);
  });
});
describe("Recon daily dispatcher evidence",()=>{
  it("prioritizes verified exact daily duty over manager fallback and rejects conflicts",()=>{
    expect(projectReconDispatcher(now,DEFAULT_RECON_SETTINGS,[candidate("duty")],[candidate("manager")])).toMatchObject({source:"DUTY",dispatcher:{sourceId:"source-duty"}});
    expect(projectReconDispatcher(now,DEFAULT_RECON_SETTINGS,[candidate("a"),candidate("b")],[candidate("manager")])).toMatchObject({source:"UNASSIGNED",reason:"MULTIPLE_DUTY"});
    expect(projectReconDispatcher(now,DEFAULT_RECON_SETTINGS,[candidate("duty",false)],[candidate("manager",false)])).toMatchObject({source:"UNASSIGNED",reason:"NO_AUTHORIZED_FALLBACK"});
  });
  it("respects configured fallback threshold and ambiguous manager roster",()=>{
    const custom={...DEFAULT_RECON_SETTINGS,dispatcherFallbackMinute:660};
    expect(projectReconDispatcher(now,custom,[],[candidate("manager")])).toMatchObject({source:"UNASSIGNED",reason:"BEFORE_FALLBACK"});
    expect(projectReconDispatcher(now,DEFAULT_RECON_SETTINGS,[],[candidate("a"),candidate("b")])).toMatchObject({source:"UNASSIGNED",reason:"MULTIPLE_FALLBACK"});
    expect(projectReconDispatcher(now,DEFAULT_RECON_SETTINGS,[],[candidate("manager")])).toMatchObject({source:"FALLBACK",dispatcher:{userId:"manager"}});
  });
});



describe("Recon workload scoped projection",()=>{
  const actor={id:"mechanic",name:"Mechanic",email:"test@local.test",isActive:true,roles:["Mechanic"],duties:{direct:[],roleDefaults:[],all:[]}};
  const user=(id:string,roles:string[])=>({id,name:id,isActive:true,userRoles:roles.map(name=>({role:{name,roleDuties:[]}})),userDuties:[]});
  function setup(){
    const mechanic=user("mechanic",["Mechanic"]), manager=user("manager",["Service Department Manager","Inventory Manager"]);
    db.location.findMany.mockResolvedValue([{id:"loc",name:"Shop"}]);
    db.schedulableResource.findMany.mockResolvedValue([mechanic,manager].map(u=>({id:`res-${u.id}`,locationId:"loc",userId:u.id,user:u,status:"ACTIVE",resourceType:{visibilityClass:"OPERATIONAL"},operatingWindows:input().windows,unavailability:[]})));
    db.userLocationAccess.findMany.mockResolvedValue([mechanic,manager].map(u=>({userId:u.id,locationId:"loc",user:u,canParticipate:true})));
    db.repairJobDispatch.findMany.mockResolvedValue([{id:"d1",locationId:"loc",technicianUserId:"mechanic",status:"ACTIVE",repairJob:{id:"job",status:"READY_FOR_REPAIR",laborGuideMinutes:60,laborClocks:[],repairOrder:{id:"ro",locationId:"loc",origin:"CUSTOMER_REPAIR"}}},{id:"d2",locationId:"loc",technicianUserId:"mechanic",status:"STAGED",repairJob:{id:"job2",status:"READY_FOR_REPAIR",laborGuideMinutes:30,laborClocks:[],repairOrder:{id:"ro",locationId:"loc",origin:"CUSTOMER_REPAIR"}}},{id:"wrong-store",locationId:"loc",technicianUserId:"mechanic",status:"ACTIVE",repairJob:{id:"private-job",repairOrder:{id:"private-ro",locationId:"other",origin:"CUSTOMER_REPAIR"}}}]);
    db.repairJobDispatch.findMany.mockResolvedValueOnce([{id:"d1",locationId:"loc",technicianUserId:"mechanic",status:"ACTIVE",repairJob:{id:"job",status:"READY_FOR_REPAIR",laborGuideMinutes:60,laborClocks:[],repairOrder:{id:"ro",locationId:"loc",origin:"CUSTOMER_REPAIR"}}},{id:"d2",locationId:"loc",technicianUserId:"mechanic",status:"STAGED",repairJob:{id:"job2",status:"READY_FOR_REPAIR",laborGuideMinutes:30,laborClocks:[],repairOrder:{id:"ro",locationId:"loc",origin:"CUSTOMER_REPAIR"}}},{id:"wrong-store",locationId:"loc",technicianUserId:"mechanic",status:"ACTIVE",repairJob:{id:"private-job",repairOrder:{id:"private-ro",locationId:"other",origin:"CUSTOMER_REPAIR"}}}]).mockResolvedValue([{id:"d1",locationId:"loc",technicianUserId:"mechanic"},{id:"d2",locationId:"loc",technicianUserId:"mechanic"}]);
    db.repairJob.findMany.mockResolvedValue([{id:"waiting-job",repairOrderId:"waiting-ro",authorizedLineKey:"manual-operation",requiredSkills:["MECHANICAL"],requiredCertifications:[],laborGuideMinutes:90,repairOrder:{locationId:"loc",origin:"CUSTOMER_REPAIR"}}]);
    db.boardDay.findUnique.mockResolvedValue({generationStatus:"GENERATED"});
    db.technicianQualification.findMany.mockResolvedValue([{technicianUserId:"mechanic",type:"SKILL",code:"MECHANICAL",sourceReference:"verified",verifiedByUserId:"manager"}]);
    db.timeAttendanceSession.findMany.mockResolvedValue([mechanic,manager].map(u=>({staffUserId:u.id,locationId:"loc",workDate:day,state:"OPEN",openedAt:input().attendance[0].openedAt,closedAt:null,breaks:[]})));
    db.staffDay.findMany.mockResolvedValue([mechanic,manager].map(u=>({userId:u.id,...input().staffDay,dutyItems:u.id==="manager"?[{id:"duty-today",sourceDuty:{name:"Shop Dispatcher"}}]:[]})));
    db.vehicleCapabilityGrant.findMany.mockResolvedValue([]);
  }
  it("scopes source reads, deduplicates active RO and redacts workforce/attendance for non-dispatch-authorized users",async()=>{
    setup();
    const result=await getReconWorkload({user:actor,grants:[],organizationId:"org",locationIds:["loc"]},new Map(),now);
    expect(result[0]).toMatchObject({locationId:"loc",capacity:{capacityKnown:true,availableQualifiedWorkers:1,activeDistinctOrders:1,freeSlots:1,workforce:[]},dispatcher:{source:"DUTY",dispatcher:{name:"manager",userId:"",sourceId:""}}});
    expect(db.repairJobDispatch.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({organizationId:"org",locationId:{in:["loc"]},repairJob:expect.objectContaining({organizationId:"org",repairOrder:expect.objectContaining({organizationId:"org",locationId:{in:["loc"]}})})})}));
    expect(db.timeAttendanceSession.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({organizationId:"org",locationId:{in:["loc"]},staffUserId:{in:["mechanic","manager"]}})}));
    expect(JSON.stringify(result)).not.toContain("openedAt");
    expect(JSON.stringify(result)).not.toContain("private-ro");
    expect(result[0].jobFit).toMatchObject({waitingJobs:1,withoutVerifiedFit:1,jobs:[]});
  });
  it("fails closed on unseen cross-store commitments without exposing their identities",async()=>{
    setup();
    db.repairJobDispatch.findMany.mockResolvedValue([{id:"d1",locationId:"loc",technicianUserId:"mechanic"},{id:"d2",locationId:"loc",technicianUserId:"mechanic"},{id:"confidential",locationId:"hidden",technicianUserId:"mechanic"}]);
    const result=await getReconWorkload({user:actor,grants:[],organizationId:"org",locationIds:["loc"]},new Map(),now);
    expect(result[0]).toMatchObject({capacity:{capacityKnown:false,capacitySlots:null},jobFit:{withVerifiedFit:0,unverified:1,jobs:[]}});
    expect(JSON.stringify(result)).not.toContain("confidential");
    expect(JSON.stringify(result)).not.toContain("hidden");
  });
  it("does not count missing roster/availability as zero or assume dispatch candidates are present",async()=>{
    setup();
    db.boardDay.findUnique.mockResolvedValue(null);
    db.timeAttendanceSession.findMany.mockResolvedValue([]);
    const result=await getReconWorkload({user:actor,grants:[],organizationId:"org",locationIds:["loc"]},new Map(),now);
    expect(result[0]).toMatchObject({capacity:{capacityKnown:false,capacitySlots:null,freeSlots:null,activeDistinctOrders:1},dispatcher:{source:"UNASSIGNED"}});
  });
});

describe("guide-based workload planning",()=>{
 it("derives remaining guide time without pretending an incomplete overrun is finished",()=>{
  const base={status:"READY_FOR_REPAIR",laborGuideMinutes:90,laborClocks:[]};
  expect(remainingGuideMinutes(base,now)).toBe(90);
  expect(remainingGuideMinutes({...base,status:"IN_PROGRESS"},now)).toBeNull();
  const clock={state:"RUNNING",accumulatedMinutes:15,startedAt:new Date(+now-45*60000),lastResumedAt:new Date(+now-15*60000)};
  expect(remainingGuideMinutes({...base,laborClocks:[clock]},now)).toBe(60);
  expect(remainingGuideMinutes({...base,laborClocks:[{...clock,accumulatedMinutes:90}]},now)).toBeNull();
  expect(remainingGuideMinutes({...base,laborClocks:[{...clock,lastResumedAt:null}]},now)).toBeNull();
 });
});
