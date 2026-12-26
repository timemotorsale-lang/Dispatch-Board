import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {INITIAL_ORGANIZATION,INITIAL_MINNEAPOLIS_LOCATION} from "@/server/appointments/location-foundation";
import type {AuthenticatedUser} from "@/server/auth/store";
import {staffSummaryBinding} from "@/server/tms-recon/staff-summary-domain";

const live={
  TMS_RECON_BOARD:"LIVE",TMS_RECON_INTERNAL_ALERTS:"LIVE",TMS_RECON_STAFF_SUMMARY_EMAIL_MODE:"LIVE",
  TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED:"YES",TMS_RECON_STAFF_SUMMARY_EMAIL_LIVE_RELEASE_APPROVED:"YES",
  TMS_RECON_STAFF_SUMMARY_EMAIL_ORGANIZATION_ID:INITIAL_ORGANIZATION.id,TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID:"site",TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID:"user",
  TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT:"manager@example.invalid",TMS_RECON_STAFF_SUMMARY_EMAIL_CANARY_RECIPIENT:"manager@example.invalid",
  TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY:"re_fixture_staff_only",TMS_RECON_STAFF_SUMMARY_EMAIL_FROM:"staff-summary@example.invalid",
  TMS_RECON_CONTACT_HASH_KEY:"synthetic-staff-summary-only-test-secret"
};
describe("Dedicated staff summary live binding",()=>{
  it("requires every separate exact canary, routing, sender and credential gate",()=>{
    expect(staffSummaryBinding(live)).toMatchObject({mode:"LIVE",recipient:live.TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT,from:live.TMS_RECON_STAFF_SUMMARY_EMAIL_FROM});
    const wrong=[
      {TMS_RECON_BOARD:"OFF"},{TMS_RECON_INTERNAL_ALERTS:"OFF"},{TMS_RECON_STAFF_SUMMARY_EMAIL_MODE:"OFF"},
      {TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED:"NO"},{TMS_RECON_STAFF_SUMMARY_EMAIL_LIVE_RELEASE_APPROVED:"NO"},
      {TMS_RECON_STAFF_SUMMARY_EMAIL_ORGANIZATION_ID:"wrong"},{TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID:""},
      {TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID:""},{TMS_RECON_STAFF_SUMMARY_EMAIL_CANARY_RECIPIENT:"other@example.invalid"},
      {TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY:""},{TMS_RECON_STAFF_SUMMARY_EMAIL_FROM:"manager@example.invalid"},
      {RESEND_API_KEY:live.TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY},{TMS_RECON_EMAIL_API_KEY:live.TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY},
      {COLLECTIONS_EMAIL_FROM:"Collections <staff-summary@example.invalid>"},{AUTH_EMAIL_FROM:"Auth <staff-summary@example.invalid>"},
      {TMS_RECON_EMAIL_FROM:live.TMS_RECON_STAFF_SUMMARY_EMAIL_FROM}
    ];
    for(const override of wrong)expect(staffSummaryBinding({...live,...override})).toBeNull();
  });
});
describe.skipIf(process.env.TMS_RECON_COMMUNICATIONS_ISOLATED_TEST!=="YES")("Durable staff summary live-path fixture",()=>{
  it("claims once, requires live opt-in, retries exact confirmed throttle, and never retries uncertainty",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.pathname!=="/tms_recon_test"||db.port!=="55617"||!db.searchParams.get("schema")?.startsWith("dispatch_board_e2e_tms_recon_"))throw new Error("Synthetic local Recon test schema required.");
    const {prisma}=await import("@/server/db/client");
    const {getReconStaffSummaryPreference,setReconStaffSummaryPreference,publishReconStaffMorningSummary,reconcileReconStaffMorningSummary}=await import("@/server/tms-recon/staff-summary");
    const gm=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
    const tag="STLIVE-"+randomUUID().slice(0,8);
    const location=await prisma.location.create({data:{...INITIAL_MINNEAPOLIS_LOCATION,id:tag,code:tag,name:"Synthetic live summary site"}});
    const actor:AuthenticatedUser={id:gm.id,email:gm.email,name:gm.name,isActive:true,roles:["General Manager"],duties:{direct:[],roleDefaults:[],all:[]}};
    const env={...live,TMS_RECON_STAFF_SUMMARY_EMAIL_LOCATION_ID:location.id,TMS_RECON_STAFF_SUMMARY_EMAIL_USER_ID:gm.id,TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT:gm.email,TMS_RECON_STAFF_SUMMARY_EMAIL_CANARY_RECIPIENT:gm.email};
    for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);
    const now=new Date("2026-12-28T15:00:00Z"),secondDay=new Date("2026-12-29T15:00:00Z"),thirdDay=new Date("2026-12-30T15:00:00Z"),fourthDay=new Date("2026-12-31T15:00:00Z");
    const acceptedId=randomUUID();
    let providerCalls=0,reply:"ACCEPTED"|"THROTTLE"|"UNKNOWN"="ACCEPTED";
    const attemptedBodies:{body:string;key:string}[]=[];
    const rows=()=>prisma.enterpriseCommandLedger.findMany({where:{organizationId:location.organizationId,locationId:location.id,domain:"TMS_RECON",subjectType:"STAFF_MORNING_SUMMARY_DELIVERY"},orderBy:[{completedAt:"asc"},{resultingVersion:"asc"}]});
    // All outbound requests intercepted here, no network transport.
    const transport=vi.fn(async(url:string,init:RequestInit)=>{
      providerCalls++;
      expect(url).toBe("https://api.resend.com/emails");
      const headers=new Headers(init.headers),body=String(init.body);
      expect(headers.get("Authorization")).toBe("Bearer "+env.TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY);
      expect(headers.get("Idempotency-Key")).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.parse(body)).toMatchObject({from:env.TMS_RECON_STAFF_SUMMARY_EMAIL_FROM,to:[gm.email],subject:"TMS Recon management morning summary"});
      expect(JSON.parse(body).text).toContain("Open alerts: 0");
      expect(JSON.parse(body).text).not.toContain(gm.email);
      expect((await rows()).at(-1)?.resultSnapshot).toMatchObject({state:"IN_FLIGHT"});
      attemptedBodies.push({body,key:headers.get("Idempotency-Key")!});
      if(reply==="UNKNOWN")throw new Error("fixture timeout");
      return reply==="THROTTLE"?new Response("",{status:429}):Response.json({id:acceptedId});
    });
    const publish=(at:Date,e:NodeJS.ProcessEnv=env)=>publishReconStaffMorningSummary({now:at,transport,env:e});
    try{
      const before={customers:await prisma.tmsReconCommunication.count(),outbound:await prisma.outboundMessage.count(),orders:await prisma.repairOrder.count()};
      expect(await publish(now)).toEqual({state:"BLOCKED",attempted:false});
      // Old dry-run consent and stale form cannot silently authorize an actual email.
      vi.stubEnv("TMS_RECON_STAFF_SUMMARY_EMAIL_MODE","DRY_RUN");
      expect(await setReconStaffSummaryPreference(actor,{optedIn:true,expectedVersion:0,idempotencyKey:randomUUID()},now)).toMatchObject({version:1});
      vi.stubEnv("TMS_RECON_STAFF_SUMMARY_EMAIL_MODE","LIVE");
      expect(await getReconStaffSummaryPreference(actor,now)).toMatchObject({mode:"LIVE",version:1,optedIn:false});
      expect(await publish(now)).toEqual({state:"BLOCKED",attempted:false});
      await expect(setReconStaffSummaryPreference(actor,{optedIn:true,expectedVersion:1,idempotencyKey:randomUUID()},now)).rejects.toThrow("Invalid preference");
      await expect(setReconStaffSummaryPreference({...actor,id:"wrong"},{optedIn:true,expectedVersion:1,idempotencyKey:randomUUID(),mode:"LIVE"},now)).rejects.toThrow("unavailable");
      const liveOptIn={optedIn:true,expectedVersion:1,idempotencyKey:randomUUID(),mode:"LIVE"};
      expect(await setReconStaffSummaryPreference(actor,liveOptIn,now)).toMatchObject({version:2});
      expect(await setReconStaffSummaryPreference(actor,liveOptIn,now)).toEqual({version:2,duplicate:true});
      expect(await reconcileReconStaffMorningSummary(now)).toEqual({state:"LIVE_TRANSPORT_REQUIRED"});
      expect(await publish(now,{...env,TMS_RECON_STAFF_SUMMARY_EMAIL_LIVE_RELEASE_APPROVED:"NO"})).toEqual({state:"DISABLED",attempted:false});
      expect(await publish(new Date("2026-12-28T18:00:00Z"))).toEqual({state:"NOT_DUE",attempted:false});
      expect(await publish(now,{...env,TMS_RECON_STAFF_SUMMARY_EMAIL_RECIPIENT:"other@example.invalid",TMS_RECON_STAFF_SUMMARY_EMAIL_CANARY_RECIPIENT:"other@example.invalid"})).toEqual({state:"BLOCKED",attempted:false});
      expect(await publish(now,{...env,TMS_RECON_STAFF_SUMMARY_EMAIL_FROM:"changed@example.invalid"})).toEqual({state:"BLOCKED",attempted:false});
      expect(await publish(now)).toEqual({state:"SENT",attempted:true});
      expect(await publish(now)).toEqual({state:"SENT",attempted:false});
      expect(providerCalls).toBe(1);
      expect(await getReconStaffSummaryPreference(actor,now)).toMatchObject({recent:{day:"2026-12-28",state:"SENT",counts:{open:0}}});
      // One confirmed-throttle retry, identical provider idempotency key and body.
      reply="THROTTLE";
      expect(await publish(secondDay)).toEqual({state:"RETRY_PENDING",attempted:true});
      expect(await publish(new Date(+secondDay+59_999))).toEqual({state:"RETRY_PENDING",attempted:false});
      reply="ACCEPTED";
      expect(await publish(new Date(+secondDay+60_000))).toEqual({state:"SENT",attempted:true});
      expect(attemptedBodies[1]).toEqual(attemptedBodies[2]);
      expect(attemptedBodies[0].key).not.toBe(attemptedBodies[1].key);
      // A timeout/unknown provider outcome is terminal, irrespective of later availability.
      reply="UNKNOWN";
      expect(await publish(thirdDay)).toEqual({state:"UNCERTAIN",attempted:true});
      reply="ACCEPTED";
      expect(await publish(new Date(+thirdDay+60_000))).toEqual({state:"UNCERTAIN",attempted:false});
      // Withdrawal between an explicit refusal and the retry prevents delivery.
      reply="THROTTLE";
      expect(await publish(fourthDay)).toEqual({state:"RETRY_PENDING",attempted:true});
      expect(await setReconStaffSummaryPreference(actor,{optedIn:false,expectedVersion:2,idempotencyKey:randomUUID(),mode:"LIVE"},fourthDay)).toMatchObject({version:3});
      expect(await publish(new Date(+fourthDay+60_000))).toEqual({state:"BLOCKED",attempted:false});
      expect(providerCalls).toBe(5);
      // An abandoned in-flight attempt remains unknown even if its original caller
      // later gets an accepted response. No duplicate dispatch while it is pending.
      const fifthDay=new Date("2027-01-04T15:00:00Z");
      expect(await setReconStaffSummaryPreference(actor,{optedIn:true,expectedVersion:3,idempotencyKey:randomUUID(),mode:"LIVE"},fifthDay)).toMatchObject({version:4});
      let announce!:()=>void,release!:()=>void;
      const started=new Promise<void>(resolve=>{announce=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});
      const delayed=vi.fn(async()=>{
        announce();await held;return Response.json({id:randomUUID()});
      });
      const inFlight=publishReconStaffMorningSummary({now:fifthDay,transport:delayed,env});
      try{
        await Promise.race([started,inFlight.then(()=>{throw new Error("Provider did not acquire claim.");})]);
        expect(await publish(new Date(+fifthDay+30_000))).toEqual({state:"IN_FLIGHT",attempted:false});
        expect(await publish(new Date(+fifthDay+6*60_000))).toEqual({state:"UNCERTAIN",attempted:false});
      }finally{release();}
      expect(await inFlight).toEqual({state:"UNCERTAIN",attempted:true});
      expect(delayed).toHaveBeenCalledTimes(1);
      expect(providerCalls).toBe(5);
      const records=await rows();
      expect(records).toHaveLength(13);
      const history=JSON.stringify(records);
      expect(history).not.toContain(gm.email);
      expect(history).not.toContain(env.TMS_RECON_STAFF_SUMMARY_EMAIL_API_KEY);
      expect(history).not.toContain(env.TMS_RECON_STAFF_SUMMARY_EMAIL_FROM);
      expect(history).not.toContain("TMS Recon management morning summary");
      expect(records.filter(r=>(r.resultSnapshot as {state?:string}).state==="SENT")).toHaveLength(2);
      expect(await prisma.tmsReconCommunication.count()).toBe(before.customers);
      expect(await prisma.outboundMessage.count()).toBe(before.outbound);
      expect(await prisma.repairOrder.count()).toBe(before.orders);
    }finally{vi.unstubAllEnvs();}
  },45000);
});
