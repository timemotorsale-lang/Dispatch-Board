import type { Prisma, PrismaClient } from "@prisma/client";
import type { AuthenticatedUser } from "@/server/auth/store";
import { prisma } from "@/server/db/client";
import { INITIAL_ORGANIZATION } from "@/server/appointments/location-foundation";
import { assertAuthenticatedUser, isManager } from "@/server/policies/access";
import { evaluateVehicleCapability, type VehicleCapabilityGrantRecord } from "@/server/enterprise-command/vehicle-capabilities";
import { evaluateVehicleOperationsFeature } from "@/server/enterprise-command/service";
import { executeAggregateMutation } from "@/server/enterprise-command/aggregate-mutation";
import { EnterpriseCommandConflictError, normalizeEnterpriseCommand } from "@/server/enterprise-command/domain";
import { normalizePromiseRevision, PROMISE_COMMAND, PROMISE_DOMAIN, PROMISE_SUBJECT, readCustomerPromiseHistories, type CustomerPromiseHistory, type PromiseRevisionSnapshot } from "./customer-promise";

const select={id:true,locationId:true,repairOrderNumber:true,serviceVisitId:true,customerId:true,vehicleId:true,openedAt:true,closedAt:true,targetAt:true,operatingState:true,origin:true,ownerUserId:true,customer:{select:{id:true,organizationId:true,status:true,mergedIntoCustomerId:true}},vehicle:{select:{organizationId:true}},serviceVisit:{select:{organizationId:true,locationId:true,vehicleId:true,customerId:true,origin:true,promisedAt:true}}} as const;
type Order=Prisma.RepairOrderGetPayload<{select:typeof select}>;
type Db=PrismaClient|Prisma.TransactionClient;
const organizationId=INITIAL_ORGANIZATION.id;
function identity(order:Order){return {id:order.id,locationId:order.locationId,serviceVisitId:order.serviceVisitId,customerId:order.customerId,openedAt:order.openedAt,originalPromiseAt:order.serviceVisit.promisedAt};}
function eligible(order:Order){return order.origin==="CUSTOMER_REPAIR"&&order.serviceVisit.origin==="CUSTOMER_REPAIR"&&order.serviceVisit.organizationId===organizationId&&order.serviceVisit.locationId===order.locationId&&order.vehicle.organizationId===organizationId&&order.serviceVisit.vehicleId===order.vehicleId&&Boolean(order.customerId)&&order.customer?.organizationId===organizationId&&order.customer.id===order.customerId&&order.serviceVisit.customerId===order.customerId;}
const open=(order:Order)=>!order.closedAt&&!["CLOSED","CANCELLED"].includes(order.operatingState)&&order.customer?.status==="ACTIVE"&&!order.customer.mergedIntoCustomerId;
async function auth(db:Db,actor:AuthenticatedUser|null,id:string,now:Date){
  const user=assertAuthenticatedUser(actor);
  const order=await db.repairOrder.findFirst({where:{organizationId,id},select});
  if(!order||!eligible(order))throw new Error("Customer repair order not found.");
  const [grants,flags]=await Promise.all([
    db.vehicleCapabilityGrant.findMany({where:{organizationId,userId:user.id},select:{capability:true,constraints:true,effect:true,locationId:true,validFrom:true,validTo:true}}),
    db.vehicleOperationsFeatureFlag.findMany({where:{organizationId}}),
  ]);
  if(!canReadCustomerPromise(user,grants,order.locationId,order.ownerUserId,now))throw new Error("Vehicle capability required: REPAIR_ORDER_VIEW.");
  const mayRevise=canReviseCustomerPromise(user,grants,order.locationId,order.ownerUserId,now)&&evaluateVehicleOperationsFeature(flags,"SHOP_OPERATIONS",user.id,order.locationId).executable;
  return {user,order,mayRevise};
}
function capability(user:AuthenticatedUser,grants:VehicleCapabilityGrantRecord[],locationId:string,ownerId:string,now:Date,capability:"REPAIR_ORDER_VIEW"|"REPAIR_ORDER_MANAGE"){
  // The field-level semantics of arbitrary constraints cannot be inferred by this new workflow.
  const constrained=grants.some(g=>g.capability===capability&&(g.locationId===null||g.locationId===locationId)&&g.validFrom<=now&&(!g.validTo||g.validTo>=now)&&g.constraints!=null&&(typeof g.constraints!=="object"||Array.isArray(g.constraints)||Object.keys(g.constraints).length>0));
  return !constrained&&evaluateVehicleCapability({actor:user,grants,locationId,now,capability,resourceOwnerUserId:ownerId,requestedFields:["customerPromise"]}).allowed;
}
export function canReadCustomerPromise(user:AuthenticatedUser,grants:VehicleCapabilityGrantRecord[],locationId:string,ownerId:string,now:Date){return capability(user,grants,locationId,ownerId,now,"REPAIR_ORDER_VIEW");}
export function canReviseCustomerPromise(user:AuthenticatedUser,grants:VehicleCapabilityGrantRecord[],locationId:string,ownerId:string,now:Date){return (isManager(user)||user.roles.includes("Service Advisor")||user.roles.includes("Service Department Manager"))&&canReadCustomerPromise(user,grants,locationId,ownerId,now)&&capability(user,grants,locationId,ownerId,now,"REPAIR_ORDER_MANAGE");}
async function readHistory(db:Db,order:Order,now:Date){return (await readCustomerPromiseHistories(db,organizationId,[identity(order)],now)).get(order.id)!;}
export async function getCustomerPromise(actor:AuthenticatedUser|null,id:string){
  return prisma.$transaction(async tx=>{
    const now=new Date(),{order,mayRevise}=await auth(tx,actor,id,now),history=await readHistory(tx,order,now);
    return {id:order.id,reference:order.repairOrderNumber,targetAt:order.targetAt.toISOString(),history:{...history,revisions:mayRevise?history.revisions:history.revisions.map(r=>({version:r.version,promisedAt:r.promisedAt,priorPromiseAt:r.priorPromiseAt,occurredAt:r.occurredAt}))},canRevise:mayRevise&&open(order)&&history.state!=="UNAVAILABLE"&&history.version<200};
  },{isolationLevel:"RepeatableRead"});
}
export type CustomerPromiseView=Awaited<ReturnType<typeof getCustomerPromise>>;
export async function recordCustomerPromise(actor:AuthenticatedUser|null,id:string,value:unknown){
  const data=normalizePromiseRevision(value),now=new Date(),{order,user,mayRevise}=await auth(prisma,actor,id,now);
  if(!mayRevise)throw new Error("Vehicle capability required: customer promise revision authority.");
  const command=normalizeEnterpriseCommand({organizationId,locationId:order.locationId,actorUserId:user.id,domain:PROMISE_DOMAIN,subjectType:PROMISE_SUBJECT,subjectId:order.id,commandType:PROMISE_COMMAND,expectedVersion:data.expectedVersion,idempotencyKey:data.idempotencyKey,reason:data.reason,payload:{promisedAt:data.promisedAt,customerContactConfirmed:data.customerContactConfirmed,channel:data.channel,contactEvidence:data.contactEvidence}});
  return executeAggregateMutation(prisma,command,"vehicle-operations.customer-promise",async(tx,version)=>{
    // Serialize against close/reopen and ordinary RO mutations without altering its version,
    // intake snapshot or internal scheduling target.
    await tx.$queryRaw`SELECT "id" FROM "RepairOrder" WHERE "id"=${order.id} AND "organizationId"=${organizationId} FOR UPDATE`;
    const fresh=await auth(tx,actor,id,new Date());
    if(!fresh.mayRevise)throw new Error("Vehicle capability required: customer promise revision authority.");
    if(fresh.order.locationId!==order.locationId||fresh.order.serviceVisitId!==order.serviceVisitId||fresh.order.customerId!==order.customerId||!open(fresh.order))throw new EnterpriseCommandConflictError("Customer repair order is no longer eligible. Refresh before recording a revision.","VERSION_CONFLICT");
    const history:CustomerPromiseHistory=await readHistory(tx,fresh.order,new Date());
    if(history.state==="UNAVAILABLE"||history.version!==data.expectedVersion||version>200)throw new EnterpriseCommandConflictError("Promise history requires review. Refresh before recording another revision.","VERSION_CONFLICT");
    if(Date.parse(data.promisedAt)<=Date.now()+60_000||data.promisedAt===history.currentPromiseAt)throw new Error("Record a different customer commitment at least one minute in the future.");
    const result:PromiseRevisionSnapshot={repairOrderId:fresh.order.id,serviceVisitId:fresh.order.serviceVisitId,locationId:fresh.order.locationId,customerId:fresh.order.customerId!,version,originalPromiseAt:history.originalPromiseAt,priorPromiseAt:history.currentPromiseAt,promisedAt:data.promisedAt,reason:data.reason,channel:data.channel,contactEvidence:data.contactEvidence,customerContactConfirmed:true};
    return {previous:{version:history.version,promisedAt:history.currentPromiseAt},result};
  });
}
