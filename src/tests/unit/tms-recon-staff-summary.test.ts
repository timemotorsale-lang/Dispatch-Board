import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {INITIAL_ORGANIZATION,INITIAL_MINNEAPOLIS_LOCATION} from "@/server/appointments/location-foundation";
import type {AuthenticatedUser} from "@/server/auth/store";
import {staffSummaryBinding,staffSummaryBusinessDay} from "@/server/tms-recon/staff-summary-domain";
import {DEFAULT_RECON_SETTINGS} from "@/server/tms-recon/settings";

const binding={TMS_RECON_BOARD:"LIVE",TMS_RECON_INTERNAL_ALERTS:"LIVE",TMS_RECON_STAFF_SUMMARY_EMAIL_MODE:"DRY_RUN",TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED:"YES",TMS_RECON_STAFF_SUMMARY_EMAIL_ORGANIZATION_ID:INITIAL_ORGANIZATION.id,TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID:"site",TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID:"user",TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT:"manager@example.invalid",TMS_RECON_CONTACT_HASH_KEY:"synthetic-staff-summary-only-test-secret"};
describe("Staff morning summary simulation boundaries",()=>{
  it("only enables a separately attested and precisely bound dry run",()=>{
    expect(staffSummaryBinding({})).toBeNull();
    expect(staffSummaryBinding(binding)).toMatchObject({recipient:"manager@example.invalid",userId:"user",locationId:"site"});
    for(const override of [{TMS_RECON_STAFF_SUMMARY_EMAIL_MODE:"LIVE"},{TMS_RECON_STAFF_SUMMARY_EMAIL_MODE:"OFF"},{TMS_RECON_INTERNAL_ALERTS:"OFF"},{TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED:"NO"},{TMS_RECON_STAFF_SUMMARY_EMAIL_ORGANIZATION_ID:"wrong"},{TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT:"bad"},{TMS_RECON_CONTACT_HASH_KEY:"short"}])expect(staffSummaryBinding({...binding,...override})).toBeNull();
  });
  it("requires an open local business morning, including summer DST and holidays",()=>{
    const day=(iso:string)=>staffSummaryBusinessDay(new Date(iso),DEFAULT_RECON_SETTINGS);
    expect(day("2026-12-28T15:00:00Z")).toBe("2026-12-28");
    expect(day("2026-07-06T14:00:00Z")).toBe("2026-07-06");
    expect(day("2026-12-28T14:59:59Z")).toBeNull();
    expect(day("2026-12-28T18:00:00Z")).toBeNull();
    expect(day("2026-12-27T16:00:00Z")).toBeNull();
    expect(staffSummaryBusinessDay(new Date("2026-12-28T15:00:00Z"),{...DEFAULT_RECON_SETTINGS,holidays:["2026-12-28"]})).toBeNull();
  });
});
describe.skipIf(process.env.TMS_RECON_COMMUNICATIONS_ISOLATED_TEST!=="YES")("Durable staff summary synthetic integration",()=>{
  it("requires explicit authenticated opt-in, scopes recipient and store, records once per morning and never sends",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||db.port!=="55617"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local Recon test schema required.");
    const {prisma}=await import("@/server/db/client");
    const {getReconStaffSummaryPreference,setReconStaffSummaryPreference,reconcileReconStaffMorningSummary}=await import("@/server/tms-recon/staff-summary");
    const gm=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
    const tag="STSUM-"+randomUUID().slice(0,8);
    const location=await prisma.location.create({data:{...INITIAL_MINNEAPOLIS_LOCATION,id:tag,code:tag,name:"Synthetic morning summary site"}});
    const actor:AuthenticatedUser={id:gm.id,email:gm.email,name:gm.name,isActive:true,roles:["General Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
    const env={...binding,TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID:location.id,TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID:gm.id,TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT:gm.email};
    for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
    const now=new Date("2026-12-28T15:00:00Z"),next=new Date("2026-12-29T15:00:00Z");
    try{
      const before={customers:await prisma.tmsReconCommunication.count(),outbound:await prisma.outboundMessage.count(),orders:await prisma.repairOrder.count()};
      expect(await getReconStaffSummaryPreference({...actor,id:"other"},now)).toBeNull();
      expect(await reconcileReconStaffMorningSummary(now)).toEqual({state:"BLOCKED"});
      expect(await getReconStaffSummaryPreference(actor,now)).toMatchObject({version:0,optedIn:false});
      const optIn={optedIn:true,expectedVersion:0,idempotencyKey:randomUUID()};
      await expect(setReconStaffSummaryPreference({...actor,id:"other"},optIn,now)).rejects.toThrow("unavailable");
      expect(await setReconStaffSummaryPreference(actor,optIn,now)).toEqual({version:1,duplicate:false});
      expect(await setReconStaffSummaryPreference(actor,optIn,now)).toEqual({version:1,duplicate:true});
      expect(await getReconStaffSummaryPreference(actor,now)).toMatchObject({version:1,optedIn:true});
      vi.stubEnv("TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT","wrong@example.invalid");
      expect(await getReconStaffSummaryPreference(actor,now)).toBeNull();
      expect(await reconcileReconStaffMorningSummary(now)).toEqual({state:"BLOCKED"});
      vi.stubEnv("TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT",gm.email);
      expect(await reconcileReconStaffMorningSummary(new Date("2026-12-28T18:00:00Z"))).toEqual({state:"NOT_DUE"});
      expect(await reconcileReconStaffMorningSummary(now)).toEqual({state:"SIMULATED"});
      expect(await reconcileReconStaffMorningSummary(now)).toEqual({state:"DUPLICATE"});
      expect(await getReconStaffSummaryPreference(actor,now)).toMatchObject({optedIn:true,recent:{day:"2026-12-28",counts:{open:0,approval:0,overdue:0,repeatQc:0}}});
      const records=await prisma.enterpriseCommandLedger.findMany({where:{organizationId:location.organizationId,locationId:location.id,domain:"TMS_RECON",subjectType:"STAFF_MORNING_SUMMARY"}});
      expect(records).toHaveLength(1);
      expect(records[0].resultSnapshot).toMatchObject({mode:"DRY_RUN",day:"2026-12-28",counts:{open:0,approval:0,overdue:0,repeatQc:0}});
      expect(JSON.stringify(records)).not.toContain(gm.email);
      expect(await prisma.enterpriseOutboxMessage.count({where:{locationId:location.id,topic:"tms-recon.staff-summary.simulated"}})).toBe(1);
      expect(await setReconStaffSummaryPreference(actor,{optedIn:false,expectedVersion:1,idempotencyKey:randomUUID()},now)).toEqual({version:2,duplicate:false});
      expect(await reconcileReconStaffMorningSummary(next)).toEqual({state:"BLOCKED"});
      expect(await getReconStaffSummaryPreference(actor,now)).toMatchObject({version:2,optedIn:false});
      expect(await prisma.tmsReconCommunication.count()).toBe(before.customers);expect(await prisma.outboundMessage.count()).toBe(before.outbound);expect(await prisma.repairOrder.count()).toBe(before.orders);
    }finally{vi.unstubAllEnvs();}
  },30000);
});
