import {randomUUID} from "node:crypto";
import {describe,it,expect} from "vitest";
import {prisma} from "@/server/db/client";
import {INITIAL_MINNEAPOLIS_LOCATION as site} from "@/server/appointments/location-foundation";
import {getCustomerPromise,recordCustomerPromise} from "@/server/repair-order/customer-promise-service";
import {PROMISE_DOMAIN,PROMISE_SUBJECT} from "@/server/repair-order/customer-promise";
import type {AuthenticatedUser} from "@/server/auth/store";

describe.skipIf(process.env.TMS_RECON_PROMISE_ISOLATED_TEST!=="YES")("Customer promise durable revision (disposable synthetic DB)",()=>{
  it("records revisions, preserves canonical intake and work target, denies unauthorized writers and safely handles replay",async()=>{
    const db=new URL(process.env.DATABASE_URL??"invalid:");
    if(db.hostname!=="127.0.0.1"||db.port!=="55617"||db.pathname!=="/tms_recon_test"||db.searchParams.get("schema")!=="dispatch_board_e2e_tms_recon_m3fresh")throw new Error("Disposable synthetic schema required");
    const actor=await prisma.user.findUniqueOrThrow({where:{email:"morgan.manager@local.test"}});
    const user:AuthenticatedUser={id:actor.id,name:actor.name,email:actor.email,isActive:true,roles:["General Manager"],duties:{all:[],direct:[],roleDefaults:[]}};
    const lead={organizationId:site.organizationId,locationId:site.id},tag=`M5-PROMISE-${randomUUID().slice(0,8)}`;
    const customer=await prisma.customer.create({data:{organizationId:site.organizationId,customerNumber:tag,displayName:"Synthetic promise customer"}});
    const vehicle=await prisma.vehicle.create({data:{organizationId:site.organizationId,vehicleNumber:tag,make:"Toyota",model:"Camry",year:2020,vinState:"NON_VIN_EXCEPTION",nonVinReason:"Synthetic only",vinValidationSource:"SYNTHETIC"}});
    const now=new Date(),original=new Date(+now+86400_000),target=new Date(+now+2*86400_000),intake={...lead,customerId:customer.id,vehicleId:vehicle.id,origin:"CUSTOMER_REPAIR",intakeSource:"WALK_IN"} as const;
    const visit=await prisma.serviceVisit.create({data:{...intake,arrivedAt:now,concernSummary:"Synthetic promise",consentStatus:"NOT_REQUIRED",transportMode:"DROP_OFF",createdByUserId:user.id,promisedAt:original}});
    const order=await prisma.repairOrder.create({data:{...intake,serviceVisitId:visit.id,repairOrderNumber:tag,openedAt:now,stageStartedAt:now,ownerUserId:user.id,targetAt:target,nextAction:"Synthetic promise"}});
    const ordinary={...user,roles:["Mechanic"]};
    const initial=await getCustomerPromise(user,order.id);expect(initial).toMatchObject({canRevise:true,history:{state:"ORIGINAL",version:0,currentPromiseAt:original.toISOString()}});
    const payload={expectedVersion:0,idempotencyKey:`${tag}-first`,promisedAt:new Date(+now+3*86400_000).toISOString(),channel:"PHONE",reason:"Delayed synthetic part",contactEvidence:"Synthetic call reference",customerContactConfirmed:true};
    await expect(recordCustomerPromise(ordinary,order.id,payload)).rejects.toThrow("revision authority");
    expect(await recordCustomerPromise(user,order.id,payload)).toMatchObject({duplicate:false,version:1});
    expect(await recordCustomerPromise(user,order.id,payload)).toMatchObject({duplicate:true,version:1});
    await expect(recordCustomerPromise(user,order.id,{...payload,idempotencyKey:`${tag}-stale`})).rejects.toThrow();
    const revised={...payload,expectedVersion:1,idempotencyKey:`${tag}-second`,promisedAt:new Date(+now+4*86400_000).toISOString()};
    expect(await recordCustomerPromise(user,order.id,revised)).toMatchObject({duplicate:false,version:2});
    const checked=await getCustomerPromise(user,order.id);expect(checked).toMatchObject({history:{state:"REVISED",version:2,originalPromiseAt:original.toISOString(),currentPromiseAt:revised.promisedAt}});expect(checked.history.revisions).toHaveLength(2);
    const restricted=await getCustomerPromise(ordinary,order.id);expect(restricted.canRevise).toBe(false);expect(restricted.history.revisions[0]).not.toHaveProperty("contactEvidence");
    expect(await prisma.serviceVisit.findUniqueOrThrow({where:{id:visit.id}})).toEqual(visit);
    expect(await prisma.repairOrder.findUniqueOrThrow({where:{id:order.id}})).toEqual(order);
    const where={organizationId:site.organizationId,domain:PROMISE_DOMAIN,subjectType:PROMISE_SUBJECT,subjectId:order.id};
    expect(await prisma.enterpriseCommandLedger.count({where})).toBe(2);expect(await prisma.enterpriseAuditEvent.count({where})).toBe(2);
    const events=await prisma.enterpriseDomainEvent.findMany({where:{organizationId:site.organizationId,domain:PROMISE_DOMAIN,aggregateType:PROMISE_SUBJECT,aggregateId:order.id}});expect(events).toHaveLength(2);expect(await prisma.enterpriseOutboxMessage.count({where:{domainEventId:{in:events.map(e=>e.id)}}})).toBe(2);
    expect(await prisma.tmsReconCommunication.count({where:{repairOrderId:order.id}})).toBe(0);
  },30000);
});
